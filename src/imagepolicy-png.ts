import { crc32 } from './packet';
import { validateImagePolicy, type ImagePolicy } from './imagepolicy';

const magic = [137, 80, 78, 71, 13, 10, 26, 10];
export async function readPngPolicy(blob: Blob): Promise<ImagePolicy | undefined> {
  const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  if (!magic.every((b, i) => signature[i] === b)) return;
  for (let offset = 8, count = 0; count < 256 && offset + 12 <= blob.size; count++) {
    const header = new Uint8Array(await blob.slice(offset, offset + 8).arrayBuffer());
    const length = new DataView(header.buffer).getUint32(0);
    if (offset + length + 12 > blob.size) return;
    if (String.fromCharCode(...header.subarray(4)) === 'vpOL') {
      if (length !== 7) return;
      const chunk = new Uint8Array(await blob.slice(offset + 4, offset + 12 + length).arrayBuffer());
      const view = new DataView(chunk.buffer);
      if (chunk[4] !== 1 || crc32(chunk.subarray(0, -4)) !== view.getUint32(chunk.length - 4)) return;
      const policy = { attempts: chunk[5], loads: chunk[6], expires: view.getUint32(7) };
      try { validateImagePolicy(policy); return policy; } catch { return; }
    }
    offset += length + 12;
  }
}
export function writePngPolicy(blob: Blob, policy: ImagePolicy): Blob {
  validateImagePolicy(policy);
  const chunk = new Uint8Array(19);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 7);
  chunk.set([118, 112, 79, 76, 1, policy.attempts, policy.loads], 4);
  view.setUint32(11, policy.expires);
  view.setUint32(15, crc32(chunk.subarray(4, 15)));
  // Keep the hint before IDAT: browser-generated photos can have hundreds of data chunks.
  return new Blob([blob.slice(0, 33), chunk, blob.slice(33)], { type: 'image/png' });
}
