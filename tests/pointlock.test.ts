import { describe, expect, it } from 'vitest';
import { openPayload, sealPayload, WrongPassphraseError } from '../src/crypto';
import { decryptDetachedFile, encryptDetachedFile } from '../src/filecrypto';
import { openKeyImage, protectImportedFileKey } from '../src/keyimages';
import { MODE_STEGO } from '../src/packet';
import { pictureBinding, pointCell, pointCells, pointPasscode, preparePointLock, prepareTolerantPointLock, readPointImage, verifyPointPicture } from '../src/pointlock';

const cover = () => ({ width: 320, height: 256, data: Uint8ClampedArray.from({ length: 320 * 256 * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 13 + 73) % 256) });
const points = [0, 213, 444, 675, 802, 1023];
const locations = [
  { x: 0.249, y: 0.249 }, { x: 0.501, y: 0.249 }, { x: 0.749, y: 0.501 },
  { x: 0.501, y: 0.749 }, { x: 0.249, y: 0.749 }, { x: 0.249, y: 0.249 },
];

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

  it('centers tolerance on each original click, including repeats across old grid boundaries', async () => {
    const lock = await prepareTolerantPointLock(cover(), locations);
    const packet = await sealPayload({ kind: 'text', text: 'forgiving placement' }, lock.passcode, MODE_STEGO);
    const image = lock.wrap(packet);
    const envelope = readPointImage(image)!;
    expect(envelope.grid).toBe(16);
    expect(envelope.offsets?.length).toBe(locations.length * 2);
    await verifyPointPicture(image, envelope);
    expect(await pictureBinding(image)).toEqual(await pictureBinding(cover()));
    for (const delta of [-0.03, 0, 0.03]) {
      const guesses = locations.map((point, index) => ({ x: point.x + delta, y: point.y + (index % 2 ? delta : -delta) }));
      expect(await openPayload(envelope.packet, pointPasscode(envelope, pointCells(envelope, guesses)))).toMatchObject({ text: 'forgiving placement' });
    }
    for (const guesses of [
      locations.map((point, index) => index ? point : { ...point, x: point.x + 0.04 }),
      [locations[1], locations[0], ...locations.slice(2)],
    ]) {
      await expect(openPayload(envelope.packet, pointPasscode(envelope, pointCells(envelope, guesses)))).rejects.toBeInstanceOf(WrongPassphraseError);
    }
    await expect(prepareTolerantPointLock(cover(), locations.slice(1))).rejects.toThrow(/6 to 16/);
    await expect(prepareTolerantPointLock(cover(), [{ x: 1, y: 0.5 }, ...locations.slice(1)])).rejects.toThrow(/inside/);
  });

  it('binds public tolerance alignment to the encrypted secret', async () => {
    const lock = await prepareTolerantPointLock(cover(), locations);
    const packet = await sealPayload({ kind: 'text', text: 'alignment is not a decryption shortcut' }, lock.passcode, MODE_STEGO);
    const image = lock.wrap(packet);
    const slot = 46 * 8;
    image.data[Math.floor(slot / 3) * 4 + slot % 3] ^= 1;
    const changed = readPointImage(image)!;
    await verifyPointPicture(image, changed);
    await expect(openPayload(changed.packet, pointPasscode(changed, pointCells(changed, locations)))).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('does not extend edge acceptance boxes or wrap guesses to the opposite image edge', async () => {
    const nearEdges = [
      { x: 0.055, y: 0.055 }, { x: 0.945, y: 0.055 }, { x: 0.055, y: 0.945 },
      { x: 0.945, y: 0.945 }, { x: 0.001, y: 0.5 }, { x: 0.999, y: 0.5 },
    ];
    const lock = await prepareTolerantPointLock(cover(), nearEdges);
    const packet = await sealPayload({ kind: 'text', text: 'bounded tolerance' }, lock.passcode, MODE_STEGO);
    const envelope = readPointImage(lock.wrap(packet))!;
    const close = nearEdges.map((point) => ({ x: Math.max(0, point.x - 0.02), y: Math.min(0.9999, point.y + 0.02) }));
    expect(await openPayload(packet, pointPasscode(envelope, pointCells(envelope, close)))).toMatchObject({ text: 'bounded tolerance' });
    for (const [index, replacement] of [[0, { x: 0, y: 0 }], [1, { x: 0.9999, y: 0 }], [4, { x: 0.9999, y: 0.5 }]] as const) {
      const wrong = nearEdges.map((point, i) => i === index ? replacement : point);
      await expect(openPayload(packet, pointPasscode(envelope, pointCells(envelope, wrong)))).rejects.toBeInstanceOf(WrongPassphraseError);
    }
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
    const lock = await prepareTolerantPointLock(cover(), locations);
    const message = 'A private note inside the picture-point key';
    const encrypted = await encryptDetachedFile(new Blob(['file protected by ordered picture points']), 'mail.txt', lock.passcode, undefined, undefined, undefined, undefined, message);
    const image = lock.wrap(encrypted.keyPacket);
    const envelope = readPointImage(image)!;
    const passcode = pointPasscode(envelope, pointCells(envelope, locations.map((point) => ({ x: point.x + 0.02, y: point.y - 0.02 }))));
    const restored = await decryptDetachedFile(encrypted.file, envelope.packet, passcode);
    expect(await restored.file.text()).toBe('file protected by ordered picture points');
    expect(restored.message).toBe(message);
    const opened = await openKeyImage(envelope.packet, passcode);
    if (opened.kind !== 'file') throw new Error('Expected file key');
    const saved = await protectImportedFileKey(opened.record, 'Picture access', 'independent local password');
    expect(await (await decryptDetachedFile(encrypted.file, saved.packet, 'independent local password')).file.text()).toBe('file protected by ordered picture points');
    expect((await decryptDetachedFile(encrypted.file, saved.packet, 'independent local password')).message).toBe(message);
  });
});
