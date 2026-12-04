import { describe, expect, it } from 'vitest';
import type { Rgba } from '../src/codeart';
import { openPayload, sealPayload, WrongPassphraseError } from '../src/crypto';
import { decryptDetachedFile, encryptDetachedFile } from '../src/filecrypto';
import { MODE_STEGO } from '../src/packet';
import { MAX_POINT_REGIONS, normalizePointRegions, pointCapacity, pointCells, pointPasscode, prepareRegionPointLock, readPointImage, verifyPointPicture, type ImageRegion } from '../src/pointlock';

const cover = () => ({ width: 320, height: 256, data: Uint8ClampedArray.from({ length: 320 * 256 * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 13 + 73) % 256) });
const layout: ImageRegion[] = Array.from({ length: 12 }, (_, index) => {
  const left = 0.05 + index % 3 * 0.3, top = 0.04 + Math.floor(index / 3) * 0.24;
  return { left, top, right: left + 0.25, bottom: top + 0.18 };
});
const sequence = [4, 0, 9, 4, 11, 0, 4, 0];
const locations = (keys = sequence, fraction = 0.1) => keys.map((key) => {
  const r = layout[key];
  return { x: r.left + (r.right - r.left) * fraction, y: r.top + (r.bottom - r.top) * fraction };
});
function putByte(image: Rgba, index: number, byte: number) {
  for (let bit = 0; bit < 8; bit++) {
    const slot = index * 8 + bit;
    const pixel = Math.floor(slot / 3) * 4 + slot % 3;
    image.data[pixel] = (image.data[pixel] & 0xfe) | ((byte >>> (7 - bit)) & 1);
  }
}

describe('whole-keypad-region image locks', () => {
  it('accepts opposite corners of every key, repeated keys and changed display scales', async () => {
    const lock = await prepareRegionPointLock(cover(), layout, locations());
    const packet = await sealPayload({ kind: 'text', text: 'whole buttons, not click centers' }, lock.passcode, MODE_STEGO);
    const image = lock.wrap(packet);
    const envelope = readPointImage(image)!;
    await verifyPointPicture(image, envelope);
    expect(envelope.regions).toEqual(normalizePointRegions(layout));
    expect(envelope.regions).toHaveLength(12);
    expect(envelope.grid).toBeUndefined();
    expect(pointCells(envelope, locations(sequence, 0.95))).toEqual(sequence);
    for (const width of [180, 640, 1440]) {
      const guesses = locations(sequence, 0.95).map((point) => ({ x: (point.x * width + 37 - 37) / width, y: (point.y * width * 0.75 + 81 - 81) / (width * 0.75) }));
      expect(await openPayload(packet, pointPasscode(envelope, pointCells(envelope, guesses)))).toMatchObject({ text: 'whole buttons, not click centers' });
    }
    for (const guesses of [locations([0, ...sequence.slice(1)]), locations([...sequence].reverse()), [{ x: 0.32, y: 0.1 }, ...locations().slice(1)]]) {
      await expect(openPayload(packet, pointPasscode(envelope, pointCells(envelope, guesses)))).rejects.toBeInstanceOf(WrongPassphraseError);
    }
  });

  it('exports the same complete layout for different secret sequences, including unused keys', async () => {
    const source = cover();
    const a = await prepareRegionPointLock(source, layout, locations());
    const b = await prepareRegionPointLock(source, layout, locations([0, 0, 0, 0, 0, 0, 0, 0]));
    expect(a.passcode).not.toBe(b.passcode);
    const packet = await sealPayload({ kind: 'text', text: 'same public layout' }, a.passcode, MODE_STEGO);
    const { packet: _a, ...metadataA } = readPointImage(a.wrap(packet))!;
    const { packet: _b, ...metadataB } = readPointImage(b.wrap(packet))!;
    expect(metadataA).toEqual(metadataB);
    expect(metadataA.regions).toEqual(normalizePointRegions(layout));
  });

  it('authenticates layout changes even when the guessed key IDs do not change', async () => {
    const lock = await prepareRegionPointLock(cover(), layout, locations());
    const packet = await sealPayload({ kind: 'text', text: 'layout is bound to the secret' }, lock.passcode, MODE_STEGO);
    const image = lock.wrap(packet);
    const slot = 48 * 8 + 7;
    image.data[Math.floor(slot / 3) * 4 + slot % 3] ^= 1;
    const changed = readPointImage(image)!;
    await verifyPointPicture(image, changed);
    expect(pointCells(changed, locations())).toEqual(sequence);
    await expect(openPayload(changed.packet, pointPasscode(changed, sequence))).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('rejects invalid layouts, out-of-key source clicks and incomplete sequences', async () => {
    for (const invalid of [
      [], [layout[0]], Array.from({ length: MAX_POINT_REGIONS + 1 }, () => layout[0]),
      [layout[0], layout[0]], [{ ...layout[0], left: -0.1 }, layout[1]],
      [{ ...layout[0], right: NaN }, layout[1]], [{ ...layout[0], right: layout[0].left }, layout[1]],
    ]) await expect(prepareRegionPointLock(cover(), invalid, locations())).rejects.toThrow();
    await expect(prepareRegionPointLock(cover(), layout, [{ x: 0.32, y: 0.1 }, ...locations().slice(1)])).rejects.toThrow(/inside/);
    await expect(prepareRegionPointLock(cover(), layout, locations().slice(0, 5))).rejects.toThrow(/6 to 16/);
    const adjacent = normalizePointRegions([{ left: 0, top: 0, right: 0.5, bottom: 1 }, { left: 0.5, top: 0, right: 1, bottom: 1 }]);
    expect(pointCells({ regions: adjacent }, [{ x: adjacent[0].right, y: 0.5 }])).toEqual([1]);
    expect(pointCells({ regions: normalizePointRegions(layout) }, [{ x: normalizePointRegions(layout)[0].right, y: 0.1 }])).toEqual([layout.length]);
  });

  it('bounds region metadata, validates image capacity and rejects damaged envelopes', async () => {
    const lock = await prepareRegionPointLock(cover(), layout, locations());
    const packet = await sealPayload({ kind: 'text', text: 'bounded format' }, lock.passcode, MODE_STEGO);
    for (const [index, byte] of [[46, 0], [46, 1], [46, 65], [46, 255], [8, 16]] as const) {
      const image = lock.wrap(packet);
      putByte(image, index, byte);
      expect(() => readPointImage(image)).toThrow(/damaged|unsupported/);
    }
    const malformed = lock.wrap(packet);
    const left = Math.round(layout[0].left * 65535);
    putByte(malformed, 51, left >>> 8); putByte(malformed, 52, left & 255);
    expect(() => readPointImage(malformed)).toThrow(/width/);
    expect(pointCapacity(cover(), 0, layout.length)).toBe(Math.floor(320 * 256 * 3 / 8) - 46 - 1 - layout.length * 8);
    const tiny = await prepareRegionPointLock({ width: 12, height: 12, data: new Uint8ClampedArray(12 * 12 * 4) }, layout, locations());
    expect(() => tiny.wrap(packet)).toThrow(/too large/);
  });

  it('uses the same region interpretation to unlock a detached file access image', async () => {
    const lock = await prepareRegionPointLock(cover(), layout, locations());
    const encrypted = await encryptDetachedFile(new Blob(['file unlocked anywhere inside each key']), 'keypad.txt', lock.passcode);
    const envelope = readPointImage(lock.wrap(encrypted.keyPacket))!;
    const passcode = pointPasscode(envelope, pointCells(envelope, locations(sequence, 0.95)));
    const restored = await decryptDetachedFile(encrypted.file, envelope.packet, passcode);
    expect(await restored.file.text()).toBe('file unlocked anywhere inside each key');
  });
});
