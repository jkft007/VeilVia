import { describe, expect, it } from 'vitest';
import { decodeCodeArt, encodeCodeArt } from '../src/codeart';
import { openPayload, sealPayload } from '../src/crypto';
import { decryptDetachedFile, encryptDetachedFile } from '../src/filecrypto';
import { createFileKeyImage, createKeyImage, openKeyImage, protectImportedFileKey } from '../src/keyimages';
import { exportBackup, protectKey, reprotectKey, unprotectKey } from '../src/keystore';
import { MODE_CODEART } from '../src/packet';
import { encodePublicKey, generateKeyPair, keyId } from '../src/pubkey';

const localPass = 'local violet meadow planet lantern';
const imagePass = 'transport river otter walnut harvest';
const importedPass = 'imported lantern planet willow orchard';
const imageRoundtrip = (packet: Uint8Array) => decodeCodeArt(encodeCodeArt(packet));

describe('saved encryption key images', () => {
  it('shares and reads only the public half without exposing private-key material or allowing decryption', async () => {
    const pair = await generateKeyPair('x25519');
    const stored = await protectKey(pair, 'Recipient', localPass);
    const packet = imageRoundtrip(await createKeyImage(stored, 'public', imagePass));
    const opened = await openKeyImage(packet, imagePass);
    expect(opened).toMatchObject({ kind: 'public', id: stored.id, label: 'Recipient', publicKey: { raw: pair.raw } });
    const payload = await openPayload(packet, imagePass);
    if (payload.kind !== 'text') throw new Error('Expected text');
    const content = JSON.parse(payload.text);
    expect(content.backup).toBeUndefined();
    expect(content.key).toBeUndefined();
    expect(content.publicKey).toMatch(/^stpub1:/);
    await expect(openKeyImage(packet, 'wrong passcode')).rejects.toThrow();
    if (opened.kind !== 'public') throw new Error('Expected public key');
    const encrypted = await encryptDetachedFile(new Blob(['secret']), 'file.txt', '', undefined, opened.publicKey);
    await expect(decryptDetachedFile(encrypted.file, packet, imagePass)).rejects.toThrow(/private key/);
  });

  it('transfers a private key with only the image passcode and imports it with independent local protection', async () => {
    const pair = await generateKeyPair('p256');
    const stored = await protectKey(pair, 'File key pair', localPass);
    const packet = imageRoundtrip(await createKeyImage(stored, 'private', imagePass, localPass));
    const opened = await openKeyImage(packet, imagePass);
    if (opened.kind !== 'private') throw new Error('Expected private key');
    expect(opened.id).toBe(stored.id);
    expect(await unprotectKey(opened.key, localPass)).toBeNull();
    const imported = await reprotectKey(opened.key, imagePass, importedPass);
    expect(await unprotectKey(imported, imagePass)).toBeNull();
    const identity = await unprotectKey(imported, importedPass);
    expect(identity).not.toBeNull();
    const encrypted = await encryptDetachedFile(new Blob(['a secret']), 'private.txt', '', undefined, pair);
    const restored = await decryptDetachedFile(encrypted.file, null, '', undefined, [identity!]);
    expect(await restored.file.text()).toBe('a secret');
    expect(await unprotectKey(stored, localPass)).not.toBeNull();
    await expect(createKeyImage(stored, 'private', imagePass, 'incorrect')).rejects.toThrow(/passphrase/);
    await expect(createKeyImage(stored, 'public', '')).rejects.toThrow(/passcode/);
    await expect(reprotectKey(stored, localPass, '')).rejects.toThrow(/passphrase/);
  });

  it('rejects mismatched key pairs, signing keys and malformed image records', async () => {
    const first = await generateKeyPair('x25519');
    const other = await generateKeyPair('x25519');
    const mismatched = await protectKey({ ...first, pkcs8: other.pkcs8 }, 'Mismatched', localPass);
    const packet = await createKeyImage(mismatched, 'private', imagePass, localPass);
    await expect(openKeyImage(packet, imagePass)).rejects.toThrow(/do not match/);
    const signing = await protectKey(await generateKeyPair('ed25519'), 'Signing', localPass);
    await expect(createKeyImage(signing, 'public', imagePass)).rejects.toThrow(/signing key/);
    const backup = await reprotectKey(signing, localPass, imagePass);
    const record = JSON.stringify({ format: 'veilvia-key-image', version: 1, kind: 'private', backup: JSON.parse(exportBackup(backup)) });
    const signingImage = await sealPayload({ kind: 'text', text: record }, imagePass, MODE_CODEART);
    await expect(openKeyImage(signingImage, imagePass)).rejects.toThrow(/signing key/);
    for (const text of ['hello', 'null', '{}', '{"format":"veilvia-key-image","version":2,"kind":"public"}']) {
      await expect(openKeyImage(await sealPayload({ kind: 'text', text }, imagePass, MODE_CODEART), imagePass)).rejects.toThrow(/supported key/);
    }
    expect(await keyId(first)).not.toBe(await keyId(other));
  });

  it('imports original one-file images and re-exports them without reusing the transport passcode locally', async () => {
    const encrypted = await encryptDetachedFile(new Blob(['legacy content']), 'legacy.txt', imagePass);
    const opened = await openKeyImage(imageRoundtrip(encrypted.keyPacket), imagePass);
    if (opened.kind !== 'file') throw new Error('Expected one-file key');
    const saved = await protectImportedFileKey(opened.record, 'Saved file access', localPass);
    await expect(decryptDetachedFile(encrypted.file, saved.packet, imagePass)).rejects.toThrow();
    expect(await (await decryptDetachedFile(encrypted.file, saved.packet, localPass)).file.text()).toBe('legacy content');
    const exported = imageRoundtrip(await createFileKeyImage(saved, localPass, importedPass));
    expect(await (await decryptDetachedFile(encrypted.file, exported, importedPass)).file.text()).toBe('legacy content');
    await expect(createFileKeyImage(saved, 'incorrect', imagePass)).rejects.toThrow();
  });

  it('imports saved-key file access images as one-file keys with the public half but no private-key backup', async () => {
    const pair = await generateKeyPair('x25519');
    const message = Array.from({ length: 2000 }, (_, i) => String.fromCharCode(0x4e00 + (Math.imul(i, 7919) & 0x3fff))).join('');
    const encrypted = await encryptDetachedFile(new Blob(['one file only']), 'shared.txt', '', undefined, pair, imagePass, undefined, message);
    const opened = await openKeyImage(imageRoundtrip(encrypted.accessPacket!), imagePass);
    if (opened.kind !== 'file') throw new Error('Expected file access key');
    expect(opened.publicKey).toEqual({ type: pair.type, raw: pair.raw });
    expect(opened.record.publicKey).toBe(await encodePublicKey(pair));
    expect(opened.record.message).toBe(message);
    const payload = await openPayload(encrypted.accessPacket!, imagePass);
    if (payload.kind !== 'text') throw new Error('Expected text');
    expect(Object.keys(JSON.parse(payload.text)).sort()).toEqual(['format', 'id', 'key', 'message', 'publicKey', 'version']);
    const saved = await protectImportedFileKey(opened.record, 'Shared attachment', localPass);
    await expect(decryptDetachedFile(encrypted.file, saved.packet, imagePass)).rejects.toThrow();
    expect(await (await decryptDetachedFile(encrypted.file, saved.packet, localPass)).file.text()).toBe('one file only');
    expect((await decryptDetachedFile(encrypted.file, saved.packet, localPass)).message).toBe(message);
    const exported = imageRoundtrip(await createFileKeyImage(saved, localPass, importedPass));
    expect((await openKeyImage(exported, importedPass)).kind).toBe('file');
    expect(await (await decryptDetachedFile(encrypted.file, exported, importedPass)).file.text()).toBe('one file only');
    expect((await decryptDetachedFile(encrypted.file, exported, importedPass)).message).toBe(message);
    const other = await encryptDetachedFile(new Blob(['not shared']), 'private.txt', '', undefined, pair);
    await expect(decryptDetachedFile(other.file, saved.packet, localPass)).rejects.toThrow(/different encrypted file/);
    const malformed = await sealPayload({ kind: 'text', text: JSON.stringify({ ...opened.record, publicKey: 'not a public key' }) }, imagePass, MODE_CODEART);
    await expect(openKeyImage(malformed, imagePass)).rejects.toThrow();
  });
});
