import { describe, expect, it } from 'vitest';
import { openPayload, sealPayload, WrongPassphraseError } from '../src/crypto';
import { decryptDetachedFile, encryptDetachedFile } from '../src/filecrypto';
import { openKeyImage, protectImportedFileKey } from '../src/keyimages';
import { MODE_STEGO } from '../src/packet';
import { pictureBinding, pointCell, pointPasscode, preparePointLock, readPointImage, verifyPointPicture } from '../src/pointlock';

const cover = () => ({ width: 320, height: 256, data: Uint8ClampedArray.from({ length: 320 * 256 * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 13 + 73) % 256) });
const points = [0, 213, 444, 675, 802, 1023];

describe('ordered picture-region locks', () => {
  it('uses the same region at any display scale, but not a neighbouring region or the wrong order', async () => {
    expect(pointCell(213 % 32 / 32 + 0.001, Math.floor(213 / 32) / 32 + 0.001)).toBe(213);
    expect(pointCell(213 % 32 / 32 + 0.03, Math.floor(213 / 32) / 32 + 0.03)).toBe(213);
    expect(() => pointCell(1, 0)).toThrow(/inside/);
    const lock = await preparePointLock(cover(), points);
    const packet = await sealPayload({ kind: 'text', text: 'ordered secret' }, lock.passcode, MODE_STEGO);
    const image = lock.wrap(packet);
    const envelope = readPointImage(image)!;
    await verifyPointPicture(image, envelope);
    expect(await openPayload(envelope.packet, pointPasscode(envelope, points))).toMatchObject({ text: 'ordered secret' });
    expect(Object.keys(envelope).sort()).toEqual(['binding', 'count', 'packet']);
    for (const cells of [[...points].reverse(), [1, ...points.slice(1)]]) {
      await expect(openPayload(envelope.packet, pointPasscode(envelope, cells))).rejects.toBeInstanceOf(WrongPassphraseError);
    }
    expect(() => pointPasscode(envelope, points.slice(1))).toThrow(/6 image points/);
    for (const invalid of [-1, 1024, 1.5, NaN]) {
      expect(() => pointPasscode(envelope, [invalid, ...points.slice(1)])).toThrow(/6 image points/);
    }
    expect(await pictureBinding(image)).toEqual(await pictureBinding(cover()));
  });

  it.each([[213, 213, 444, 213, 444, 444], Array<number>(6).fill(213)])('counts repeated regions as ordered steps (%j)', async (...cells) => {
    const lock = await preparePointLock(cover(), cells);
    const packet = await sealPayload({ kind: 'text', text: 'repeated clicks' }, lock.passcode, MODE_STEGO);
    const image = lock.wrap(packet);
    const envelope = readPointImage(image)!;
    expect(envelope.count).toBe(cells.length);
    await verifyPointPicture(image, envelope);
    expect(await openPayload(envelope.packet, pointPasscode(envelope, cells))).toMatchObject({ text: 'repeated clicks' });
    const wrong = cells.slice().reverse();
    if (wrong.every((cell, index) => cell === cells[index])) wrong[1] = wrong[1] === 213 ? 444 : 213;
    await expect(openPayload(envelope.packet, pointPasscode(envelope, wrong))).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(() => pointPasscode(envelope, cells.slice(1))).toThrow(/6 image points/);
  });

  it('does not alter the selected picture beyond RGB low bits and rejects changed pictures or damaged envelopes', async () => {
    const source = cover();
    const lock = await preparePointLock(source, points);
    const packet = await sealPayload({ kind: 'text', text: 'protected' }, lock.passcode, MODE_STEGO);
    const image = lock.wrap(packet);
    expect(image.data.every((byte, i) => i % 4 === 3 ? byte === 255 : (byte & 0xfe) === (source.data[i] & 0xfe))).toBe(true);
    expect(readPointImage(source)).toBeNull();
    image.data[image.data.length - 4] ^= 4;
    await expect(verifyPointPicture(image, readPointImage(image)!)).rejects.toThrow(/picture has changed/);
    const damaged = lock.wrap(packet);
    // The grid field is stored after the eight-byte envelope marker.
    const slot = 8 * 8;
    damaged.data[Math.floor(slot / 3) * 4 + slot % 3] ^= 1;
    expect(() => readPointImage(damaged)).toThrow(/damaged/);
    await expect(preparePointLock(source, points.slice(0, 5))).rejects.toThrow();
    const small = await preparePointLock({ width: 8, height: 8, data: new Uint8ClampedArray(256) }, points);
    expect(() => small.wrap(packet)).toThrow(/too large/);
  });

  it('unlocks a file key and imports it with independent local protection', async () => {
    const repeated = [0, 213, 0, 0, 213, 213];
    const lock = await preparePointLock(cover(), repeated);
    const encrypted = await encryptDetachedFile(new Blob(['file protected by ordered picture points']), 'mail.txt', lock.passcode);
    const image = lock.wrap(encrypted.keyPacket);
    const envelope = readPointImage(image)!;
    const passcode = pointPasscode(envelope, repeated);
    const restored = await decryptDetachedFile(encrypted.file, envelope.packet, passcode);
    expect(await restored.file.text()).toBe('file protected by ordered picture points');
    const opened = await openKeyImage(envelope.packet, passcode);
    if (opened.kind !== 'file') throw new Error('Expected file key');
    const saved = await protectImportedFileKey(opened.record, 'Picture access', 'independent local password');
    expect(await (await decryptDetachedFile(encrypted.file, saved.packet, 'independent local password')).file.text()).toBe('file protected by ordered picture points');
  });
});
