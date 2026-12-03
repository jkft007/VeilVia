import type { Rgba } from './codeart';
import { parsePacket } from './packet';

export const POINT_GRID = 32;
export const MIN_POINTS = 6;
export const MAX_POINTS = 16;
const MAGIC = new TextEncoder().encode('VVPOINT1');
const HEADER = 46;
const bs = (data: Uint8Array) => data as unknown as BufferSource;
const hex = (data: Uint8Array) => Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('');
const offset = (slot: number) => Math.floor(slot / 3) * 4 + slot % 3;
export const pointCapacity = (image: Pick<Rgba, 'width' | 'height'>) => Math.max(0, Math.floor(image.width * image.height * 3 / 8) - HEADER);

export interface PointEnvelope {
  count: number;
  binding: Uint8Array;
  packet: Uint8Array;
}

export function pointCell(x: number, y: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= 1 || y >= 1) throw new Error('Choose a point inside the image.');
  return Math.floor(y * POINT_GRID) * POINT_GRID + Math.floor(x * POINT_GRID);
}

function validatePoints(cells: readonly number[], count: number): void {
  if (count < MIN_POINTS || count > MAX_POINTS || cells.length !== count ||
    cells.some((cell) => !Number.isInteger(cell) || cell < 0 || cell >= POINT_GRID ** 2) ||
    new Set(cells).size !== count) throw new Error(`Select ${count} different image regions in the correct order.`);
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

export function pointPasscode(envelope: Pick<PointEnvelope, 'count' | 'binding'>, cells: readonly number[]): string {
  validatePoints(cells, envelope.count);
  if (envelope.binding.length !== 32) throw new Error('The image-point lock is damaged.');
  return `VeilVia:image-points:v1:${POINT_GRID}:${envelope.count}:${hex(envelope.binding)}:${cells.join(',')}`;
}

export async function preparePointLock(image: Rgba, cells: readonly number[]) {
  validatePoints(cells, cells.length);
  const cover: Rgba = { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
  const binding = await pictureBinding(cover);
  const count = cells.length;
  return {
    passcode: pointPasscode({ count, binding }, cells),
    wrap(packet: Uint8Array): Rgba {
      parsePacket(packet);
      if (packet.length > pointCapacity(cover)) throw new Error('This secret is too large for the selected image. Choose a larger image, hide less, or use Files to encrypt the file separately.');
      const bytes = new Uint8Array(HEADER + packet.length);
      bytes.set(MAGIC);
      bytes[8] = POINT_GRID;
      bytes[9] = count;
      bytes.set(binding, 10);
      new DataView(bytes.buffer).setUint32(42, packet.length);
      bytes.set(packet, HEADER);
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

export function readPointImage(image: Rgba): PointEnvelope | null {
  const capacity = pointCapacity(image);
  if (image.data.length !== image.width * image.height * 4 || image.width * image.height * 3 < HEADER * 8) return null;
  const read = (start: number, length: number) => {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length * 8; i++) bytes[i >>> 3] |= (image.data[offset(start * 8 + i)] & 1) << (7 - i % 8);
    return bytes;
  };
  if (!MAGIC.every((b, i) => read(i, 1)[0] === b)) return null;
  const header = read(0, HEADER);
  const count = header[9];
  const length = new DataView(header.buffer).getUint32(42);
  if (header[8] !== POINT_GRID || count < MIN_POINTS || count > MAX_POINTS || !length || length > capacity) throw new Error('The image-point lock is damaged or unsupported. Use the original PNG.');
  const packet = read(HEADER, length);
  parsePacket(packet);
  return { count, binding: header.slice(10, 42), packet };
}

export async function verifyPointPicture(image: Rgba, envelope: PointEnvelope): Promise<void> {
  const actual = await pictureBinding(image);
  if (!actual.every((b, i) => b === envelope.binding[i])) throw new Error('This picture has changed. Use the original point-locked PNG without resizing, cropping or conversion.');
}

export async function pointLockId(packet: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bs(packet))));
}
