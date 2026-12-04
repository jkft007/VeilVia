import { describe, expect, it } from 'vitest';
import { measurePointAccuracy } from '../src/pointaccuracy';
import { sealPayload } from '../src/crypto';
import { MODE_STEGO } from '../src/packet';
import { pointCells, pointPasscode, prepareTolerantPointLock, readPointImage, type ImagePoint } from '../src/pointlock';

const image = { width: 96, height: 96, data: new Uint8ClampedArray(96 * 96 * 4).fill(255) };
const original = [
  { x: 0.249, y: 0.249 }, { x: 0.501, y: 0.249 }, { x: 0.749, y: 0.501 },
  { x: 0.501, y: 0.749 }, { x: 0.249, y: 0.749 }, { x: 0.249, y: 0.249 },
];
async function fixture(points = original) {
  const lock = await prepareTolerantPointLock(image, points);
  const packet = await sealPayload({ kind: 'text', text: 'accuracy test' }, lock.passcode, MODE_STEGO);
  return { lock, packet, envelope: readPointImage(lock.wrap(packet))! };
}

describe('point accuracy calibration', () => {
  it('reports the worst ordered step rather than hiding a failure in an average', async () => {
    const { envelope } = await fixture();
    const repeated = original.map((point, index) => ({ x: point.x + (index === 5 ? 0.041 : 0.01), y: point.y - 0.02 }));
    const result = measurePointAccuracy(original, repeated, envelope);
    expect(result.maximum).toBeCloseTo(4.1);
    expect(result.suggestedPercent).toBe(5);
    expect(result.errors.map((error) => error.accepted)).toEqual([true, true, true, true, true, false]);
    expect(result.trials.filter((trial) => trial.passed === 6).map((trial) => trial.percent)).toEqual([5, 6, 8, 10]);
    expect(() => measurePointAccuracy(original, repeated.slice(1), envelope)).toThrow(/same number/);
  });

  it('does not recommend widening tolerance to hide swapped landmarks or wrong order', async () => {
    const { envelope } = await fixture();
    const result = measurePointAccuracy(original, [original[1], original[0], ...original.slice(2)], envelope);
    expect(result.maximum).toBeCloseTo(25.2);
    expect(result.suggestedPercent).toBeUndefined();
    expect(result.errors.filter((error) => !error.accepted)).toHaveLength(2);
    expect(result.trials.every((trial) => trial.passed === 4)).toBe(true);
  });

  it('exposes an apparent 3% movement that fails after screen-pixel rounding on a small image', async () => {
    const displayed = { width: 160, height: 120 };
    const clicked = {
      x: Math.floor(0.26 * displayed.width) / displayed.width,
      y: Math.floor(0.26 * displayed.height) / displayed.height,
    };
    const points = Array.from({ length: 6 }, () => ({ ...clicked }));
    const { envelope } = await fixture(points);
    const repeated = points.map((point, index) => index ? point : {
      ...point, x: Math.floor((0.26 + 0.03) * displayed.width) / displayed.width,
    });
    const result = measurePointAccuracy(points, repeated, envelope);
    expect(result.maximum).toBeCloseTo(3.125);
    expect(result.errors[0].accepted).toBe(false);
    expect(result.trials.find((trial) => trial.percent === 3)?.passed).toBe(5);
  });

  it('accepts 3% and rejects 3.2% in every direction across all 256 sub-cell alignments', async () => {
    const { packet } = await fixture();
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
    for (let phase = 0; phase < 256; phase++) {
      const points = original.map((point, index) => ({
        x: (Math.floor(point.x * 16) + (phase + 0.01) / 256) / 16,
        y: (Math.floor(point.y * 16) + ((phase + index * 43) % 256 + 0.99) / 256) / 16,
      }));
      const lock = await prepareTolerantPointLock(image, points);
      const envelope = readPointImage(lock.wrap(packet))!;
      for (const [dx, dy] of directions) {
        for (const [delta, accepted] of [[0.03, true], [0.032, false]] as const) {
          const guesses = points.map((point) => ({ x: point.x + delta * dx, y: point.y + delta * dy }));
          expect(pointPasscode(envelope, pointCells(envelope, guesses)) === lock.passcode, `phase ${phase}, direction ${dx}/${dy}, delta ${delta}`).toBe(accepted);
        }
      }
    }
  });

  it('measures image-relative percentages consistently after resizing, zooming and scrolling', async () => {
    const { envelope } = await fixture();
    for (const width of [160, 320, 660, 1440]) {
      for (const aspect of [0.5, 0.75, 2]) {
        for (const zoom of [0.5, 1, 2, 4]) {
          const rect = { left: 37 - width / 3, top: 81 - width / 2, width: width * zoom, height: width * zoom * aspect };
          const repeated: ImagePoint[] = original.map((point) => {
            const clientX = rect.left + (point.x + 0.03) * rect.width;
            const clientY = rect.top + (point.y - 0.03) * rect.height;
            return { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height };
          });
          const result = measurePointAccuracy(original, repeated, envelope);
          expect(result.maximum).toBeCloseTo(3);
          expect(result.suggestedPercent).toBe(3.5);
          expect(result.errors.every((error) => error.accepted)).toBe(true);
          expect(result.trials.find((trial) => trial.percent === 3)?.passed).toBe(6);
        }
      }
    }
  });
});
