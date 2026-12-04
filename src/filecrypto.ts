import { openPayload, safeFileName, sealPayload } from './crypto';
import { MODE_CODEART, parsePacket, SLOT_PASS } from './packet';
import { encodePublicKey, type Identity, type PublicKey } from './pubkey';
import type { ImagePolicy } from './imagepolicy';

// v1: magic(8), file id(16), nonce prefix(8), plaintext size(8 BE), filename byte length(2 BE).
// The encrypted filename is chunk 0, followed by 4 MiB data chunks. Each has a 16-byte GCM tag.
// Every chunk authenticates the complete header; its nonce is prefix + chunk index(4 BE).
const MAGIC = new TextEncoder().encode('VVFILE01');
const HEADER_SIZE = 42;
const TAG_SIZE = 16;
const CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_NAME_SIZE = 480;
// Allow six-byte JSON escapes per message character plus the key and encryption envelope.
export const MAX_FILE_KEY_PACKET = 16 * 1024;
export const MAX_FILE_MESSAGE_LENGTH = 2000;
const bs = (data: Uint8Array) => data as unknown as BufferSource;
const hex = (data: Uint8Array) => Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from(text.match(/../g)!, (pair) => parseInt(pair, 16));
const damaged = () => new Error('The encrypted file is damaged, incomplete or has been modified.');

export interface FileKeyRecord {
  format: 'veilvia-file-key';
  version: 1;
  id: string;
  key: string;
  publicKey?: string;
  message?: string;
}

export function parseFileKeyRecord(text: string): FileKeyRecord {
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    throw new Error('This image is not a file key.');
  }
  if (record?.format === 'veilvia-key-image' && record.kind === 'public') {
    throw new Error('This image contains only a public key. Use a file access image containing the secret file key, or the matching saved private key.');
  }
  if (!record || record.format !== 'veilvia-file-key' || record.version !== 1 ||
    typeof record.id !== 'string' || !/^[0-9a-f]{32}$/.test(record.id) ||
    typeof record.key !== 'string' || !/^[0-9a-f]{64}$/.test(record.key)) throw new Error('This image is not a supported file key.');
  if (record.publicKey !== undefined && (typeof record.publicKey !== 'string' || record.publicKey.length > 256 || !/^stpub1:[A-Za-z0-9_-]+$/.test(record.publicKey))) {
    throw new Error('This image is not a supported file key.');
  }
  if (record.message !== undefined && (typeof record.message !== 'string' || record.message.length > MAX_FILE_MESSAGE_LENGTH)) {
    throw new Error('This image contains an unsupported file message.');
  }
  return { format: record.format, version: record.version, id: record.id, key: record.key, ...(record.publicKey ? { publicKey: record.publicKey } : {}), ...(record.message ? { message: record.message } : {}) };
}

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
  recipient?: PublicKey,
  accessImagePasscode?: string,
  policy?: ImagePolicy,
  message = '',
): Promise<{ file: Blob; keyPacket: Uint8Array; accessPacket?: Uint8Array }> {
  if (typeof message !== 'string' || message.length > MAX_FILE_MESSAGE_LENGTH) throw new Error(`Keep the file message to ${MAX_FILE_MESSAGE_LENGTH} characters or fewer.`);
  if (!recipient && !passcode.trim()) throw new Error('Enter a passcode to protect the key image.');
  if (recipient && passcode) throw new Error('A saved public key uses its matching private key, not a shared image passcode.');
  if (accessImagePasscode !== undefined && (!recipient || !accessImagePasscode.trim())) throw new Error('A saved-key file access image needs a non-empty image passcode.');
  const count = chunkCount(file.size);
  let header = new Uint8Array(HEADER_SIZE);
  header.set(MAGIC);
  header.set(crypto.getRandomValues(new Uint8Array(24)), 8);
  const encodedName = new TextEncoder().encode(safeFileName(name));
  const view = new DataView(header.buffer);
  view.setBigUint64(32, BigInt(file.size));
  view.setUint16(40, encodedName.length);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const key = await importKey(raw, 'encrypt');
    const record: FileKeyRecord = { format: 'veilvia-file-key', version: 1, id: hex(header.subarray(8, 24)), key: hex(raw), ...(message ? { message } : {}) };
    // Image expiry must not expire the private-key recovery envelope embedded in the file.
    const keyPacket = await sealPayload({ kind: 'text', text: JSON.stringify(record) }, passcode, MODE_CODEART, undefined, 0, 0, '', 0, recipient ? [recipient] : [], false, undefined, 'public', recipient ? undefined : policy);
    const accessPacket = accessImagePasscode === undefined ? undefined : await sealPayload({
      kind: 'text', text: JSON.stringify({ ...record, publicKey: await encodePublicKey(recipient!) }),
    }, accessImagePasscode, MODE_CODEART, undefined, 0, 0, '', 0, [], false, undefined, 'public', policy);
    if (recipient) {
      // v2 embeds the recipient-wrapped content key; the complete envelope is authenticated by every file chunk.
      const extended = new Uint8Array(HEADER_SIZE + 4 + keyPacket.length);
      extended.set(header);
      extended[7] = 0x32;
      new DataView(extended.buffer).setUint32(HEADER_SIZE, keyPacket.length);
      extended.set(keyPacket, HEADER_SIZE + 4);
      header = extended;
    }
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
    return { file: new Blob(parts, { type: 'application/octet-stream' }), keyPacket, ...(accessPacket ? { accessPacket } : {}) };
  } finally {
    raw.fill(0);
  }
}

export async function decryptDetachedFile(
  file: Blob,
  keyPacket: Uint8Array | null,
  passcode: string,
  progress: (done: number, total: number) => void = () => {},
  identities: Identity[] = [],
): Promise<{ file: Blob; name: string; message?: string }> {
  if (file.size < HEADER_SIZE + TAG_SIZE || (keyPacket && keyPacket.length > MAX_FILE_KEY_PACKET)) throw damaged();
  let header = new Uint8Array(await file.slice(0, HEADER_SIZE).arrayBuffer());
  const savedKey = header[7] === 0x32;
  const usingAccessImage = savedKey && keyPacket !== null && !identities.length;
  if (!MAGIC.every((b, i) => i === 7 ? header[i] === b || savedKey : header[i] === b)) throw new Error('Choose a VeilVia encrypted .vvfile file.');
  if (savedKey) {
    const lengthBytes = await file.slice(HEADER_SIZE, HEADER_SIZE + 4).arrayBuffer();
    if (lengthBytes.byteLength !== 4) throw damaged();
    const length = new DataView(lengthBytes).getUint32(0);
    if (!length || length > MAX_FILE_KEY_PACKET || file.size < HEADER_SIZE + 4 + length + TAG_SIZE) throw damaged();
    header = new Uint8Array(await file.slice(0, HEADER_SIZE + 4 + length).arrayBuffer());
    if (usingAccessImage) {
      if (!passcode.trim()) throw new Error('Enter the file access image passcode.');
      const packet = parsePacket(keyPacket!);
      if (packet.slots?.length && !packet.slots.some((slot) => slot.type === SLOT_PASS)) {
        throw new Error('Select the matching private key from Your keys. A public key alone cannot decrypt this file.');
      }
    } else {
      keyPacket = header.subarray(HEADER_SIZE + 4);
      if (!identities.length) throw new Error('Select the matching private key from Your keys, or provide a file access image. A public key alone cannot decrypt this file.');
    }
  } else {
    if (!passcode.trim()) throw new Error('Enter the key image passcode.');
    if (!keyPacket) throw new Error('Choose the original key image or its saved one-file key.');
  }
  const view = new DataView(header.buffer);
  const size = Number(view.getBigUint64(32));
  const count = chunkCount(size);
  const nameSize = view.getUint16(40);
  if (!nameSize || nameSize > MAX_NAME_SIZE || file.size !== header.length + nameSize + TAG_SIZE + size + count * TAG_SIZE) throw damaged();
  const opened = await openPayload(keyPacket!, savedKey && !usingAccessImage ? '' : passcode, Date.now(), identities);
  if (opened.kind !== 'text') throw new Error('This image is not a file key.');
  const record = parseFileKeyRecord(opened.text);
  if (record.id !== hex(header.subarray(8, 24))) throw new Error('This key image belongs to a different encrypted file.');
  const raw = unhex(record.key);
  let key: CryptoKey;
  try {
    key = await importKey(raw, 'decrypt');
  } finally {
    raw.fill(0);
  }
  const parts: Blob[] = [];
  let offset = header.length;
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
    return { name, file: new Blob(parts, { type: 'application/octet-stream' }), ...(record.message ? { message: record.message } : {}) };
  } catch (e) {
    parts.length = 0;
    throw e;
  }
}
