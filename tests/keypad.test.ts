import { describe, expect, it } from 'vitest';
import type { Rgba } from '../src/codeart';
import { detectKeypadRegions } from '../src/keypad';
import { pointCells, pointPasscode, prepareRegionPointLock, readPointImage } from '../src/pointlock';
import { openPayload, sealPayload } from '../src/crypto';
import { MODE_STEGO } from '../src/packet';

function keypad({ width = 360, height = 480, dark = false, rounded = false, circular = false, outlined = false, noise = false, color = false, wide = false } = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  const boxes = Array.from({ length: 12 }, (_, key) => {
    const left = Math.round(width * (0.06 + key % 3 * 0.3)), top = Math.round(height * (0.04 + Math.floor(key / 3) * 0.24));
    return { left, top, right: left + Math.round(width * 0.25), bottom: top + Math.round(height * 0.18) };
  });
  if (wide) { boxes.splice(10, 2); boxes[9].right = Math.round(width * 0.91); }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const box = boxes.find((b) => {
      if (x < b.left || x >= b.right || y < b.top || y >= b.bottom) return false;
      if (!rounded && !circular) return true;
      const r = Math.round(Math.min(b.right - b.left, b.bottom - b.top) * (circular ? 0.5 : 0.16));
      const dx = Math.max(b.left + r - x, 0, x - (b.right - r - 1));
      const dy = Math.max(b.top + r - y, 0, y - (b.bottom - r - 1));
      return dx * dx + dy * dy <= r * r;
    });
    const border = box && Math.min(x - box.left, box.right - 1 - x, y - box.top, box.bottom - 1 - y) < Math.max(2, width / 100);
    const glyph = box && x > box.left + (box.right - box.left) * 0.4 && x < box.left + (box.right - box.left) * 0.6 &&
      y > box.top + (box.bottom - box.top) * 0.3 && y < box.top + (box.bottom - box.top) * 0.7;
    const value = box && (!outlined || border) ? dark ? 35 : 225 : dark ? 225 : 35;
    const i = (y * width + x) * 4;
    const jitter = noise ? (x * 13 + y * 17 + x * y % 19) % 17 - 8 : 0;
    for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, (glyph ? 128 : color ? box ? [190, 60, 120][c] : [70, 120, 110][c] : value) + jitter));
    data[i + 3] = 255;
  }
  return { image: { width, height, data }, boxes };
}

describe('automatic keypad outlines', () => {
  it.each([
    {}, { dark: true }, { rounded: true }, { circular: true }, { outlined: true }, { noise: true }, { color: true },
    { width: 900, height: 1200, rounded: true, noise: true }, { width: 480, height: 320 },
  ])('finds the complete layout, not the glyphs, for %j', (options) => {
    const { image, boxes } = keypad(options);
    const regions = detectKeypadRegions(image);
    expect(regions).toHaveLength(boxes.length);
    boxes.forEach((box, index) => {
      const region = regions[index];
      expect(region.left).toBeCloseTo(box.left / image.width, 1);
      expect(region.top).toBeCloseTo(box.top / image.height, 1);
      expect(region.right).toBeCloseTo(box.right / image.width, 1);
      expect(region.bottom).toBeCloseTo(box.bottom / image.height, 1);
    });
  });

  it('includes a wide bottom key and leaves no overlapping outlines', () => {
    const { image, boxes } = keypad({ wide: true });
    const regions = detectKeypadRegions(image);
    expect(regions).toHaveLength(boxes.length);
    expect(regions.at(-1)!.right - regions.at(-1)!.left).toBeGreaterThan(0.8);
    for (const a of regions) for (const b of regions) if (a !== b) {
      expect(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top).toBe(false);
    }
  });

  it('returns no suggestions for missing edges, an isolated rectangle, texture or invalid input', () => {
    const flat: Rgba = { width: 240, height: 320, data: new Uint8ClampedArray(240 * 320 * 4).fill(255) };
    expect(detectKeypadRegions(flat)).toEqual([]);
    const { image, boxes } = keypad();
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const b = boxes[0];
      if (x >= b.left && x < b.right && y >= b.top && y < b.bottom) continue;
      const i = (y * image.width + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = 35;
    }
    expect(detectKeypadRegions(image)).toEqual([]);
    for (let i = 0; i < flat.data.length; i += 4) {
      const pixel = i / 4, x = pixel % flat.width, y = Math.floor(pixel / flat.width);
      flat.data[i] = (x * 19 + y * 47 + x * y * 7) % 256;
      flat.data[i + 1] = (x * 71 + y * 23) % 256;
      flat.data[i + 2] = (x * 7 + y * 97) % 256;
    }
    expect(detectKeypadRegions(flat)).toEqual([]);
    expect(detectKeypadRegions({ ...flat, data: new Uint8ClampedArray(8) })).toEqual([]);
    expect(detectKeypadRegions({ width: 0, height: 0, data: new Uint8ClampedArray() })).toEqual([]);
  });

  it('carries the confirmed full layout to recipients and accepts opposite sides of the detected keys', async () => {
    const { image } = keypad({ rounded: true });
    const original = new Uint8ClampedArray(image.data);
    const regions = detectKeypadRegions(image);
    const keys = [0, 8, 3, 0, 11, 6];
    const points = (fraction: number) => keys.map((key) => {
      const r = regions[key];
      return { x: r.left + (r.right - r.left) * fraction, y: r.top + (r.bottom - r.top) * fraction };
    });
    const lock = await prepareRegionPointLock(image, regions, points(0.15));
    const packet = await sealPayload({ kind: 'text', text: 'automatic keypad' }, lock.passcode, MODE_STEGO);
    const envelope = readPointImage(lock.wrap(packet))!;
    expect(envelope.regions).toEqual(regions);
    expect(pointCells(envelope, points(0.85))).toEqual(keys);
    expect(await openPayload(packet, pointPasscode(envelope, keys))).toMatchObject({ text: 'automatic keypad' });
    expect(image.data.every((value, index) => value === original[index])).toBe(true);
  });
});
