import type { Rgba } from './codeart';
import { parsePacket } from './packet';

export const POINT_GRID = 32;
export const TOLERANT_POINT_GRID = 16;
export const MIN_POINTS = 6;
export const MAX_POINTS = 16;
const MAGIC = new TextEncoder().encode('VVPOINT1');
const TOLERANT_MAGIC = new TextEncoder().encode('VVPOINT2');
const HEADER = 46;
const bs = (data: Uint8Array) => data as unknown as BufferSource;
const hex = (data: Uint8Array) => Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('');
const offset = (slot: number) => Math.floor(slot / 3) * 4 + slot % 3;
export const pointCapacity = (image: Pick<Rgba, 'width' | 'height'>, alignedPoints = 0) => Math.max(0, Math.floor(image.width * image.height * 3 / 8) - HEADER - alignedPoints * 2);

export interface ImagePoint { x: number; y: number }

export interface PointEnvelope {
  count: number;
  binding: Uint8Array;
  packet: Uint8Array;
  grid?: number;
  offsets?: Uint8Array;
}

export function pointCell(x: number, y: number, grid = POINT_GRID): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= 1 || y >= 1) throw new Error('Choose a point inside the image.');
  return Math.floor(y * grid) * grid + Math.floor(x * grid);
}

export function pointCells(envelope: Pick<PointEnvelope, 'grid' | 'offsets'>, points: readonly ImagePoint[]): number[] {
  const grid = envelope.grid ?? POINT_GRID;
  return points.map((point, index) => {
    const cell = pointCell(point.x, point.y, grid);
    if (!envelope.offsets) return cell;
    const x = Math.floor(point.x * grid - ((envelope.offsets[index * 2] + 0.5) / 256 - 0.5));
    const y = Math.floor(point.y * grid - ((envelope.offsets[index * 2 + 1] + 0.5) / 256 - 0.5));
    // Keep out-of-grid guesses wrong rather than clamping them onto an edge landmark.
    return x < 0 || y < 0 || x >= grid || y >= grid ? grid ** 2 : y * grid + x;
  });
}

function validatePoints(cells: readonly number[], count: number, limit = POINT_GRID ** 2): void {
  if (count < MIN_POINTS || count > MAX_POINTS || cells.length !== count ||
    cells.some((cell) => !Number.isInteger(cell) || cell < 0 || cell >= limit)) throw new Error(`Select ${count} image points in the correct order. Repeated regions are allowed.`);
}

// Ignore only the RGB bits used for the envelope, so visible picture changes cannot silently change the landmarks.
export async function pictureBinding(image: Rgba): Promise<Uint8Array> {
  const data = new Uint8Array(8 + image.width * image.height * 3);
  const view = new DataView(data.buffer);
  view.setUint32(0, image.width);
  view.setUint32(4, image.height);
  for (let i = 8; i < data.length; i++) data[i] = image.data[offset(i - 8)] & 0xfe;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

export function pointPasscode(envelope: Pick<PointEnvelope, 'count' | 'binding' | 'grid' | 'offsets'>, cells: readonly number[]): string {
  const grid = envelope.grid ?? POINT_GRID;
  validatePoints(cells, envelope.count, grid ** 2 + (envelope.offsets ? 1 : 0));
  if (envelope.binding.length !== 32) throw new Error('The image-point lock is damaged.');
  if (envelope.offsets || envelope.grid !== undefined) {
    if (grid !== TOLERANT_POINT_GRID || envelope.offsets?.length !== envelope.count * 2) throw new Error('The image-point alignment is damaged.');
    return `VeilVia:image-points:v2:${grid}:${envelope.count}:${hex(envelope.binding)}:${hex(envelope.offsets)}:${cells.join(',')}`;
  }
  return `VeilVia:image-points:v1:${POINT_GRID}:${envelope.count}:${hex(envelope.binding)}:${cells.join(',')}`;
}

async function prepareLock(image: Rgba, cells: readonly number[], alignment?: { grid: number; offsets: Uint8Array }) {
  validatePoints(cells, cells.length, alignment ? alignment.grid ** 2 : undefined);
  const cover: Rgba = { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
  const binding = await pictureBinding(cover);
  const count = cells.length;
  const descriptor = { count, binding, ...alignment };
  const extra = alignment?.offsets.length ?? 0;
  return {
    passcode: pointPasscode(descriptor, cells),
    wrap(packet: Uint8Array): Rgba {
      parsePacket(packet);
      if (packet.length > pointCapacity(cover, extra / 2)) throw new Error('This secret is too large for the selected image. Choose a larger image, hide less, or use Files to encrypt the file separately.');
      const bytes = new Uint8Array(HEADER + extra + packet.length);
      bytes.set(alignment ? TOLERANT_MAGIC : MAGIC);
      bytes[8] = alignment?.grid ?? POINT_GRID;
      bytes[9] = count;
      bytes.set(binding, 10);
      new DataView(bytes.buffer).setUint32(42, packet.length);
      if (alignment) bytes.set(alignment.offsets, HEADER);
      bytes.set(packet, HEADER + extra);
      const data = new Uint8ClampedArray(cover.data);
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      for (let i = 0; i < bytes.length * 8; i++) {
        const o = offset(i);
        data[o] = (data[o] & 0xfe) | ((bytes[i >>> 3] >>> (7 - i % 8)) & 1);
      }
      return { width: cover.width, height: cover.height, data };
    },
  };
}

export const preparePointLock = (image: Rgba, cells: readonly number[]) => prepareLock(image, cells);

export async function prepareTolerantPointLock(image: Rgba, points: readonly ImagePoint[]) {
  if (points.length < MIN_POINTS || points.length > MAX_POINTS) throw new Error(`Select ${MIN_POINTS} to ${MAX_POINTS} image points in order.`);
  const grid = TOLERANT_POINT_GRID;
  const offsets = new Uint8Array(points.length * 2);
  points.forEach((point, index) => {
    pointCell(point.x, point.y);
    // Publish only sub-cell alignment, never the chosen cell. Center each acceptance box on its original click.
    offsets[index * 2] = Math.floor((point.x * grid % 1) * 256);
    offsets[index * 2 + 1] = Math.floor((point.y * grid % 1) * 256);
  });
  const alignment = { grid, offsets };
  return prepareLock(image, pointCells(alignment, points), alignment);
}

export function readPointImage(image: Rgba): PointEnvelope | null {
  if (image.data.length !== image.width * image.height * 4 || image.width * image.height * 3 < HEADER * 8) return null;
  const read = (start: number, length: number) => {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length * 8; i++) bytes[i >>> 3] |= (image.data[offset(start * 8 + i)] & 1) << (7 - i % 8);
    return bytes;
  };
  const marker = read(0, 8);
  const tolerant = TOLERANT_MAGIC.every((b, i) => marker[i] === b);
  if (!tolerant && !MAGIC.every((b, i) => marker[i] === b)) return null;
  const header = read(0, HEADER);
  const count = header[9];
  const extra = tolerant ? count * 2 : 0;
  const length = new DataView(header.buffer).getUint32(42);
  if (header[8] !== (tolerant ? TOLERANT_POINT_GRID : POINT_GRID) || count < MIN_POINTS || count > MAX_POINTS || !length || length > pointCapacity(image, extra / 2)) throw new Error('The image-point lock is damaged or unsupported. Use the original PNG.');
  const packet = read(HEADER + extra, length);
  parsePacket(packet);
  return { count, binding: header.slice(10, 42), packet, ...(tolerant ? { grid: header[8], offsets: read(HEADER, extra) } : {}) };
}

export async function verifyPointPicture(image: Rgba, envelope: PointEnvelope): Promise<void> {
  const actual = await pictureBinding(image);
  if (!actual.every((b, i) => b === envelope.binding[i])) throw new Error('This picture has changed. Use the original point-locked PNG without resizing, cropping or conversion.');
}

export async function pointLockId(packet: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bs(packet))));
}
