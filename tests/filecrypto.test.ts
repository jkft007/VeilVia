import { describe, expect, it, vi } from 'vitest';
import { decodeCodeArt, encodeCodeArt } from '../src/codeart';
import { ExpiredError, openPayload, sealPayload, WrongPassphraseError } from '../src/crypto';
import { decryptDetachedFile, encryptDetachedFile, MAX_FILE_MESSAGE_LENGTH, parseFileKeyRecord } from '../src/filecrypto';
import { MODE_CODEART } from '../src/packet';
import { generateKeyPair, importIdentity, type KeyType } from '../src/pubkey';

const passcode = 'violet lantern otter meadow planet';
const bytes = (blob: Blob) => blob.arrayBuffer().then((b) => new Uint8Array(b));
const data = (size: number) => Uint8Array.from({ length: size }, (_, i) => (Math.imul(i, 7919) >>> 3) & 255);
const replace = async (blob: Blob, offset: number) => {
  const b = await bytes(blob);
  b[offset] ^= 1;
  return new Blob([b]);
};

describe('separate encrypted files and passcode-protected key images', () => {
  it('roundtrips exact binary contents and a Unicode filename through the key image', async () => {
    const original = data(10000);
    const encrypted = await encryptDetachedFile(new Blob([original]), 'données 📄.bin', passcode);
    const packet = decodeCodeArt(encodeCodeArt(encrypted.keyPacket));
    const restored = await decryptDetachedFile(encrypted.file, packet, passcode);
    expect(restored.name).toBe('données 📄.bin');
    expect(restored.message).toBeUndefined();
    expect(Buffer.compare(await bytes(restored.file), original)).toBe(0);
    expect(new TextDecoder().decode(await encrypted.file.arrayBuffer())).not.toContain('données');
    await expect(openPayload(packet, 'wrong passcode')).rejects.toBeInstanceOf(WrongPassphraseError);
    await expect(decryptDetachedFile(encrypted.file, packet, 'wrong passcode')).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('encrypts a multiline Unicode message with the file key, preserving it as literal text', async () => {
    const message = '  For you 🎁\n<script>do not run this</script>\nありがとう\n  ';
    const encrypted = await encryptDetachedFile(new Blob(['attachment']), 'gift.txt', passcode, undefined, undefined, undefined, undefined, message);
    const packet = decodeCodeArt(encodeCodeArt(encrypted.keyPacket));
    const restored = await decryptDetachedFile(encrypted.file, packet, passcode);
    expect(restored.message).toBe(message);
    expect(await restored.file.text()).toBe('attachment');
    const opened = await openPayload(packet, passcode);
    expect(opened.kind === 'text' && JSON.parse(opened.text).message).toBe(message);
    const decode = new TextDecoder();
    expect(decode.decode(await encrypted.file.arrayBuffer())).not.toContain('For you');
    expect(decode.decode(packet)).not.toContain('For you');
    const tampered = packet.slice();
    tampered[tampered.length - 1] ^= 1;
    await expect(decryptDetachedFile(encrypted.file, tampered, passcode)).rejects.toThrow();
    await expect(decryptDetachedFile(await replace(encrypted.file, encrypted.file.size - 1), packet, passcode)).rejects.toThrow(/damaged/);
  });

  it('accepts maximum-length Unicode and JSON-escaped messages and rejects longer or malformed messages', async () => {
    for (const message of ['界'.repeat(MAX_FILE_MESSAGE_LENGTH), '\0'.repeat(MAX_FILE_MESSAGE_LENGTH)]) {
      const encrypted = await encryptDetachedFile(new Blob([]), 'empty.txt', passcode, undefined, undefined, undefined, undefined, message);
      expect((await decryptDetachedFile(encrypted.file, encrypted.keyPacket, passcode)).message).toBe(message);
    }
    const tooLong = 'x'.repeat(MAX_FILE_MESSAGE_LENGTH + 1);
    await expect(encryptDetachedFile(new Blob([]), 'empty.txt', passcode, undefined, undefined, undefined, undefined, tooLong)).rejects.toThrow(/2000 characters/);
    const record = { format: 'veilvia-file-key', version: 1, id: '00'.repeat(16), key: '00'.repeat(32) };
    for (const message of [null, 17, {}, [], tooLong]) {
      expect(() => parseFileKeyRecord(JSON.stringify({ ...record, message }))).toThrow(/file message/);
    }
  });

  describe.each<KeyType>(['x25519', 'p256'])('detached files with saved key pairs (%s)', (type) => {
    it('encrypts using only the public key and decrypts only with its matching private key', async () => {
      const pair = await generateKeyPair(type);
      const identity = await importIdentity(pair.type, pair.raw, pair.pkcs8);
      const other = await generateKeyPair(type);
      const otherIdentity = await importIdentity(other.type, other.raw, other.pkcs8);
      const original = data(4 * 1024 * 1024 + 17);
      const message = 'Private-key-only recipient note';
      const a = await encryptDetachedFile(new Blob([original]), 'recipient.bin', '', undefined, pair, undefined, undefined, message);
      const b = await encryptDetachedFile(new Blob([original]), 'recipient.bin', '', undefined, pair);
      expect(a.accessPacket).toBeUndefined();
      expect(new TextDecoder().decode(await a.file.slice(0, 8).arrayBuffer())).toBe('VVFILE02');
      expect(Buffer.compare(await bytes(a.file.slice(0, 100)), await bytes(b.file.slice(0, 100)))).not.toBe(0);
      await expect(decryptDetachedFile(a.file, null, '')).rejects.toThrow(/private key/);
      await expect(decryptDetachedFile(a.file, a.keyPacket, passcode)).rejects.toThrow(/public key alone/);
      await expect(decryptDetachedFile(a.file, null, '', undefined, [otherIdentity])).rejects.toThrow();
      const restored = await decryptDetachedFile(a.file, null, '', undefined, [identity]);
      expect(restored.name).toBe('recipient.bin');
      expect(restored.message).toBe(message);
      expect(new TextDecoder().decode(await a.file.arrayBuffer())).not.toContain(message);
      expect(Buffer.compare(await bytes(restored.file), original)).toBe(0);
      await expect(decryptDetachedFile(await replace(a.file, a.file.size - 1), null, '', undefined, [identity])).rejects.toThrow(/damaged/);
      await expect(decryptDetachedFile(await replace(a.file, 24), null, '', undefined, [identity])).rejects.toThrow(/damaged/);
      await expect(decryptDetachedFile(await replace(a.file, 42), null, '', undefined, [identity])).rejects.toThrow(/damaged/);
      await expect(decryptDetachedFile(await replace(a.file, 50), null, '', undefined, [identity])).rejects.toThrow();
      await expect(decryptDetachedFile(new Blob([a.file, new Uint8Array([0])]), null, '', undefined, [identity])).rejects.toThrow(/damaged/);
    });

    it('explicitly shares access to one file by image without sharing the reusable private key', async () => {
      const pair = await generateKeyPair(type);
      const identity = await importIdentity(pair.type, pair.raw, pair.pkcs8);
      const original = data(4 * 1024 * 1024 + 17);
      const deadline = Math.floor(Date.now() / 1000) + 300;
      const message = 'The same private note through either recovery route';
      const encrypted = await encryptDetachedFile(new Blob([original]), 'shared.bin', '', undefined, pair, passcode, { attempts: 3, loads: 2, expires: deadline }, message);
      const other = await encryptDetachedFile(new Blob(['another file']), 'other.txt', '', undefined, pair, passcode);
      const packet = decodeCodeArt(encodeCodeArt(encrypted.accessPacket!));
      for (const [image, code, identities] of [[packet, passcode, []], [null, '', [identity]]] as const) {
        const restored = await decryptDetachedFile(encrypted.file, image, code, undefined, [...identities]);
        expect(restored.name).toBe('shared.bin');
        expect(restored.message).toBe(message);
        expect(Buffer.compare(await bytes(restored.file), original)).toBe(0);
      }
      await expect(decryptDetachedFile(encrypted.file, packet, 'wrong passcode')).rejects.toBeInstanceOf(WrongPassphraseError);
      await expect(decryptDetachedFile(encrypted.file, packet, '')).rejects.toThrow(/passcode/);
      await expect(decryptDetachedFile(other.file, packet, passcode)).rejects.toThrow(/different encrypted file/);
      await expect(decryptDetachedFile(encrypted.file, other.accessPacket!, passcode)).rejects.toThrow(/different encrypted file/);
      for (const offset of [24, 50, encrypted.file.size - 1]) {
        await expect(decryptDetachedFile(await replace(encrypted.file, offset), packet, passcode)).rejects.toThrow(/damaged/);
      }
      await expect(decryptDetachedFile(encrypted.file.slice(0, -1), packet, passcode)).rejects.toThrow(/damaged/);
      await expect(encryptDetachedFile(new Blob([]), 'empty.txt', '', undefined, pair, '  ')).rejects.toThrow(/passcode/);
      await expect(encryptDetachedFile(new Blob([]), 'empty.txt', passcode, undefined, pair)).rejects.toThrow(/matching private key/);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(deadline * 1000);
      try {
        await expect(decryptDetachedFile(encrypted.file, packet, passcode)).rejects.toBeInstanceOf(ExpiredError);
        const restored = await decryptDetachedFile(encrypted.file, null, '', undefined, [identity]);
        expect(restored.message).toBe(message);
        expect(Buffer.compare(await bytes(restored.file), original)).toBe(0);
      } finally { clock.mockRestore(); }
    });
  });

  it('supports empty files, sanitises names and generates a new key for every file', async () => {
    const a = await encryptDetachedFile(new Blob([]), '..\\folder\\empty.txt', passcode);
    const b = await encryptDetachedFile(new Blob([]), '..\\folder\\empty.txt', passcode);
    const first = await openPayload(a.keyPacket, passcode);
    const second = await openPayload(b.keyPacket, passcode);
    expect(first.kind === 'text' && second.kind === 'text' && first.text !== second.text).toBe(true);
    const restored = await decryptDetachedFile(a.file, a.keyPacket, passcode);
    expect(restored.name).toBe('empty.txt');
    expect(restored.file.size).toBe(0);
    await expect(decryptDetachedFile(a.file, b.keyPacket, passcode)).rejects.toThrow(/different encrypted file/);
    await expect(encryptDetachedFile(new Blob([]), 'empty.txt', '  ')).rejects.toThrow(/passcode/);
    await expect(decryptDetachedFile(a.file, a.keyPacket, '')).rejects.toThrow(/passcode/);
  });

  it('handles files beyond the existing 8 MB image-secret limit in authenticated chunks', async () => {
    const original = data(8 * 1024 * 1024 + 19);
    const blob = new Blob([original]);
    const reading = vi.spyOn(blob, 'arrayBuffer');
    const encryptedProgress = vi.fn();
    const encrypted = await encryptDetachedFile(blob, 'large.zip', passcode, encryptedProgress);
    expect(reading).not.toHaveBeenCalled();
    const decryptedProgress = vi.fn();
    const restored = await decryptDetachedFile(encrypted.file, encrypted.keyPacket, passcode, decryptedProgress);
    expect(Buffer.compare(await bytes(restored.file), original)).toBe(0);
    expect(encryptedProgress).toHaveBeenLastCalledWith(original.length, original.length);
    expect(decryptedProgress).toHaveBeenLastCalledWith(original.length, original.length);

    // Swapping two complete same-sized chunks must not authenticate.
    const firstData = 42 + 'large.zip'.length + 16;
    const chunk = 4 * 1024 * 1024 + 16;
    const swapped = new Blob([
      encrypted.file.slice(0, firstData),
      encrypted.file.slice(firstData + chunk, firstData + 2 * chunk),
      encrypted.file.slice(firstData, firstData + chunk),
      encrypted.file.slice(firstData + 2 * chunk),
    ]);
    await expect(decryptDetachedFile(swapped, encrypted.keyPacket, passcode)).rejects.toThrow(/damaged/);
    await expect(decryptDetachedFile(await replace(encrypted.file, encrypted.file.size - 1), encrypted.keyPacket, passcode)).rejects.toThrow(/damaged/);
  });

  it('rejects tampered headers, encrypted names, ciphertext, truncation and appended bytes', async () => {
    const encrypted = await encryptDetachedFile(new Blob([data(100)]), 'document.pdf', passcode);
    for (const offset of [24, 32, 40, 42, encrypted.file.size - 1]) {
      await expect(decryptDetachedFile(await replace(encrypted.file, offset), encrypted.keyPacket, passcode)).rejects.toThrow(/damaged/);
    }
    for (const altered of [encrypted.file.slice(0, -1), new Blob([encrypted.file, new Uint8Array([0])])]) {
      await expect(decryptDetachedFile(altered, encrypted.keyPacket, passcode)).rejects.toThrow(/damaged/);
    }
    await expect(decryptDetachedFile(new Blob(['not a file']), encrypted.keyPacket, passcode)).rejects.toThrow();
    await expect(decryptDetachedFile(await replace(encrypted.file, 0), encrypted.keyPacket, passcode)).rejects.toThrow(/VeilVia/);
  });

  it('rejects ordinary images/messages and malformed or unsupported key records', async () => {
    const encrypted = await encryptDetachedFile(new Blob(['abc']), 'file.txt', passcode);
    const opened = await openPayload(encrypted.keyPacket, passcode);
    if (opened.kind !== 'text') throw new Error('Expected key record');
    const record = JSON.parse(opened.text);
    for (const text of ['hello', 'null', '{}', JSON.stringify({ ...record, version: 2 }), JSON.stringify({ ...record, key: 'nope' })]) {
      const packet = await sealPayload({ kind: 'text', text }, passcode, MODE_CODEART);
      await expect(decryptDetachedFile(encrypted.file, packet, passcode)).rejects.toThrow(/file key/);
    }
    const packet = await sealPayload({ kind: 'file', name: 'other.bin', data: new Uint8Array(0) }, passcode, MODE_CODEART);
    await expect(decryptDetachedFile(encrypted.file, packet, passcode)).rejects.toThrow(/not a file key/);
    const wrongKey = await sealPayload({ kind: 'text', text: JSON.stringify({ ...record, key: '00'.repeat(32) }) }, passcode, MODE_CODEART);
    await expect(decryptDetachedFile(encrypted.file, wrongKey, passcode)).rejects.toThrow(/damaged/);
  });
});
