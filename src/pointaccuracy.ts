import { pointCells, type ImagePoint, type PointEnvelope } from './pointlock';

export function measurePointAccuracy(original: readonly ImagePoint[], repeated: readonly ImagePoint[], envelope: PointEnvelope) {
  if (!original.length || original.length !== repeated.length || original.length !== envelope.count) throw new Error('Complete the same number of points in both rounds.');
  const expected = pointCells(envelope, original);
  const actual = pointCells(envelope, repeated);
  const errors = original.map((point, index) => {
    const x = Math.abs(point.x - repeated[index].x) * 100;
    const y = Math.abs(point.y - repeated[index].y) * 100;
    return { x, y, required: Math.max(x, y), accepted: expected[index] === actual[index] };
  });
  const maximum = Math.max(...errors.map((error) => error.required));
  const suggestion = Math.max(1, Math.ceil((maximum + 0.5 - 1e-10) * 2) / 2);
  return {
    errors,
    maximum,
    suggestedPercent: suggestion <= 10 ? suggestion : undefined,
    trials: [1, 2, 3, 3.125, 4, 5, 6, 8, 10].map((percent) => ({
      percent,
      passed: errors.filter((error) => error.required <= percent + 1e-10).length,
    })),
  };
}
