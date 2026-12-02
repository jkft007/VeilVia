import { openPayload, safeFileName, sealPayload } from './crypto';
import { MODE_CODEART } from './packet';

// v1: magic(8), file id(16), nonce prefix(8), plaintext size(8 BE), filename byte length(2 BE).
// The encrypted filename is chunk 0, followed by 4 MiB data chunks. Each has a 16-byte GCM tag.
// Every chunk authenticates the complete header; its nonce is prefix + chunk index(4 BE).
const MAGIC = new TextEncoder().encode('VVFILE01');
const HEADER_SIZE = 42;
const TAG_SIZE = 16;
const CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_NAME_SIZE = 480;
const bs = (data: Uint8Array) => data as unknown as BufferSource;
const hex = (data: Uint8Array) => Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from(text.match(/../g)!, (pair) => parseInt(pair, 16));
const damaged = () => new Error('The encrypted file is damaged, incomplete or has been modified.');

function chunkCount(size: number): number {
  const count = Math.ceil(size / CHUNK_SIZE);
  if (!Number.isSafeInteger(size) || size < 0 || count >= 0xffffffff) throw damaged();
  return count;
}

function nonce(header: Uint8Array, index: number): Uint8Array {
  const iv = new Uint8Array(12);
  iv.set(header.subarray(24, 32));
  new DataView(iv.buffer).setUint32(8, index);
  return iv;
}

async function importKey(raw: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bs(raw), 'AES-GCM', false, [usage]);
}

export async function encryptDetachedFile(
  file: Blob,
  name: string,
  passcode: string,
  progress: (done: number, total: number) => void = () => {},
): Promise<{ file: Blob; keyPacket: Uint8Array }> {
  if (!passcode.trim()) throw new Error('Enter a passcode to protect the key image.');
  const count = chunkCount(file.size);
  const header = new Uint8Array(HEADER_SIZE);
  header.set(MAGIC);
  header.set(crypto.getRandomValues(new Uint8Array(24)), 8);
  const encodedName = new TextEncoder().encode(safeFileName(name));
  const view = new DataView(header.buffer);
  view.setBigUint64(32, BigInt(file.size));
  view.setUint16(40, encodedName.length);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const key = await importKey(raw, 'encrypt');
    const keyPacket = await sealPayload({
      kind: 'text',
      text: JSON.stringify({ format: 'veilvia-file-key', version: 1, id: hex(header.subarray(8, 24)), key: hex(raw) }),
    }, passcode, MODE_CODEART);
    const parts: BlobPart[] = [bs(header)];
    const encryptChunk = (data: Uint8Array, index: number) => crypto.subtle.encrypt({
      name: 'AES-GCM', iv: bs(nonce(header, index)), additionalData: bs(header),
    }, key, bs(data));
    parts.push(await encryptChunk(encodedName, 0));
    progress(0, file.size);
    for (let i = 0; i < count; i++) {
      const start = i * CHUNK_SIZE;
      const bytes = new Uint8Array(await file.slice(start, start + CHUNK_SIZE).arrayBuffer());
      try {
        parts.push(await encryptChunk(bytes, i + 1));
      } finally {
        bytes.fill(0);
      }
      progress(Math.min(start + CHUNK_SIZE, file.size), file.size);
    }
    return { file: new Blob(parts, { type: 'application/octet-stream' }), keyPacket };
  } finally {
    raw.fill(0);
  }
}

export async function decryptDetachedFile(
  file: Blob,
  keyPacket: Uint8Array,
  passcode: string,
  progress: (done: number, total: number) => void = () => {},
): Promise<{ file: Blob; name: string }> {
  if (!passcode.trim()) throw new Error('Enter the key image passcode.');
  if (file.size < HEADER_SIZE + TAG_SIZE || keyPacket.length > 4096) throw damaged();
  const header = new Uint8Array(await file.slice(0, HEADER_SIZE).arrayBuffer());
  if (!MAGIC.every((b, i) => header[i] === b)) throw new Error('Choose a VeilVia encrypted .vvfile file.');
  const view = new DataView(header.buffer);
  const size = Number(view.getBigUint64(32));
  const count = chunkCount(size);
  const nameSize = view.getUint16(40);
  if (!nameSize || nameSize > MAX_NAME_SIZE || file.size !== HEADER_SIZE + nameSize + TAG_SIZE + size + count * TAG_SIZE) throw damaged();
  const opened = await openPayload(keyPacket, passcode);
  if (opened.kind !== 'text') throw new Error('This image is not a file key.');
  let record;
  try {
    record = JSON.parse(opened.text);
  } catch {
    throw new Error('This image is not a file key.');
  }
  if (!record || record.format !== 'veilvia-file-key' || record.version !== 1 ||
    typeof record.id !== 'string' || !/^[0-9a-f]{32}$/.test(record.id) ||
    typeof record.key !== 'string' || !/^[0-9a-f]{64}$/.test(record.key)) throw new Error('This image is not a supported file key.');
  if (record.id !== hex(header.subarray(8, 24))) throw new Error('This key image belongs to a different encrypted file.');
  const raw = unhex(record.key);
  let key: CryptoKey;
  try {
    key = await importKey(raw, 'decrypt');
  } finally {
    raw.fill(0);
  }
  const parts: Blob[] = [];
  let offset = HEADER_SIZE;
  const decryptChunk = async (length: number, index: number): Promise<Uint8Array> => {
    const encrypted = await file.slice(offset, offset + length + TAG_SIZE).arrayBuffer();
    offset += length + TAG_SIZE;
    try {
      return new Uint8Array(await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: bs(nonce(header, index)), additionalData: bs(header),
      }, key, encrypted));
    } catch {
      throw damaged();
    }
  };
  try {
    const nameBytes = await decryptChunk(nameSize, 0);
    let name: string;
    try {
      name = safeFileName(new TextDecoder('utf-8', { fatal: true }).decode(nameBytes));
    } finally {
      nameBytes.fill(0);
    }
    progress(0, size);
    for (let i = 0; i < count; i++) {
      const bytes = await decryptChunk(Math.min(CHUNK_SIZE, size - i * CHUNK_SIZE), i + 1);
      parts.push(new Blob([bs(bytes)]));
      bytes.fill(0);
      progress(Math.min((i + 1) * CHUNK_SIZE, size), size);
    }
    return { name, file: new Blob(parts, { type: 'application/octet-stream' }) };
  } catch (e) {
    parts.length = 0;
    throw e;
  }
}
