import { openPayload, sealPayload } from './crypto';
import { MAX_FILE_KEY_PACKET, parseFileKeyRecord, type FileKeyRecord } from './filecrypto';
import { exportBackup, parseBackup, reprotectKey, unprotectKey, type StoredFileKey, type StoredKey } from './keystore';
import { MODE_CODEART } from './packet';
import { decodePublicKey, encodePublicKey, keyId, unwrapWith, wrapForRecipient, type PublicKey } from './pubkey';
import type { ImagePolicy } from './imagepolicy';

export type OpenedKeyImage = (
  | { kind: 'public'; id: string; label: string; publicKey: PublicKey }
  | { kind: 'private'; id: string; label: string; key: StoredKey }
  | { kind: 'file'; id: string; label: string; record: FileKeyRecord; publicKey?: PublicKey }) & { expires?: number };

export async function createKeyImage(
  key: StoredKey,
  kind: 'public' | 'private',
  passcode: string,
  keyPassphrase = '',
  policy?: ImagePolicy,
): Promise<Uint8Array> {
  if (!passcode.trim()) throw new Error('Enter a passcode to protect the key image.');
  if (key.type === 'ed25519') throw new Error('Choose an encryption key, not a signing key.');
  const content = kind === 'public'
    ? { publicKey: await encodePublicKey({ type: key.type, raw: key.pub }), label: key.label }
    : { backup: JSON.parse(exportBackup(await reprotectKey(key, keyPassphrase, passcode))) };
  return sealPayload({ kind: 'text', text: JSON.stringify({ format: 'veilvia-key-image', version: 1, kind, ...content }) }, passcode, MODE_CODEART, undefined, 0, 0, '', 0, [], false, undefined, 'public', policy);
}

export async function openKeyImage(packet: Uint8Array, passcode: string): Promise<OpenedKeyImage> {
  if (!passcode.trim()) throw new Error('Enter the key image passcode.');
  if (packet.length > MAX_FILE_KEY_PACKET) throw new Error('This image is too large to be a supported key image.');
  const opened = await openPayload(packet, passcode);
  if (opened.kind !== 'text') throw new Error('This image does not contain a supported key.');
  const expiry = opened.expires ? { expires: opened.expires } : {};
  let value;
  try {
    value = JSON.parse(opened.text);
  } catch {
    throw new Error('This image does not contain a supported key.');
  }
  if (value?.format === 'veilvia-file-key') {
    const record = parseFileKeyRecord(opened.text);
    const publicKey = record.publicKey ? await decodePublicKey(record.publicKey) : undefined;
    if (publicKey?.type === 'ed25519') throw new Error('The included public key is a signing key, not a file encryption key.');
    return { kind: 'file', id: record.id, label: 'Imported one-file key', record, ...(publicKey ? { publicKey } : {}), ...expiry };
  }
  if (!value || value.format !== 'veilvia-key-image' || value.version !== 1) throw new Error('This image does not contain a supported key.');
  if (value.kind === 'public' && typeof value.publicKey === 'string') {
    const publicKey = await decodePublicKey(value.publicKey);
    if (publicKey.type === 'ed25519') throw new Error('This is a signing key, not a file encryption key.');
    return { kind: 'public', id: await keyId(publicKey), label: typeof value.label === 'string' ? value.label.slice(0, 60) : 'Imported public key', publicKey, ...expiry };
  }
  if (value.kind === 'private' && value.backup && typeof value.backup === 'object') {
    const key = await parseBackup(JSON.stringify(value.backup));
    if (key.type === 'ed25519') throw new Error('This is a signing key, not a file decryption key.');
    const identity = await unprotectKey(key, passcode);
    if (!identity) throw new Error('The private key in this image could not be unlocked.');
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const bind = crypto.getRandomValues(new Uint8Array(12));
    const slot = await wrapForRecipient(challenge, { type: key.type, raw: key.pub }, bind);
    const answer = await unwrapWith(identity, slot, bind);
    if (!answer || !challenge.every((b, i) => answer[i] === b)) throw new Error('The public and private keys in this image do not match.');
    answer.fill(0);
    return { kind: 'private', id: key.id, label: key.label, key, ...expiry };
  }
  throw new Error('This image does not contain a supported key.');
}

export async function protectImportedFileKey(record: FileKeyRecord, label: string, passphrase: string): Promise<StoredFileKey> {
  if (!passphrase.trim()) throw new Error('Choose a local passphrase for this key.');
  const packet = await sealPayload({ kind: 'text', text: JSON.stringify(record) }, passphrase, MODE_CODEART);
  return { id: record.id, label: label.trim().slice(0, 60) || 'One-file key', packet, created: Date.now() };
}

export async function createFileKeyImage(key: StoredFileKey, keyPassphrase: string, passcode: string, policy?: ImagePolicy): Promise<Uint8Array> {
  const opened = await openKeyImage(key.packet, keyPassphrase);
  if (opened.kind !== 'file' || opened.id !== key.id) throw new Error('The saved file key is damaged.');
  if (!passcode.trim()) throw new Error('Enter a passcode to protect the key image.');
  return sealPayload({ kind: 'text', text: JSON.stringify(opened.record) }, passcode, MODE_CODEART, undefined, 0, 0, '', 0, [], false, undefined, 'public', policy);
}
