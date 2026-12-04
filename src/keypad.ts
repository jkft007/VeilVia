import type { Rgba } from './codeart';
import { MAX_POINT_REGIONS, normalizePointRegions, type ImageRegion } from './pointlock';

interface ButtonEdge { left: number; top: number; right: number; bottom: number; quality: number }

export function detectKeypadRegions(image: Rgba): ImageRegion[] {
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 32 || image.height < 32 ||
    image.data.length !== image.width * image.height * 4) return [];
  const scale = Math.min(1, 640 / Math.max(image.width, image.height));
  const width = Math.round(image.width * scale), height = Math.round(image.height * scale);
  const size = width * height;
  const rgb = new Uint8Array(size * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = Math.min(image.width - 1, (x + 0.5) * image.width / width - 0.5);
    const sy = Math.min(image.height - 1, (y + 0.5) * image.height / height - 0.5);
    const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
    for (let c = 0; c < 3; c++) {
      const sample = (px: number, py: number) => {
        const i = (py * image.width + px) * 4;
        return image.data[i + c];
      };
      rgb[(y * width + x) * 3 + c] = (sample(x0, y0) * (1 - fx) + sample(Math.min(x0 + 1, image.width - 1), y0) * fx) * (1 - fy) +
        (sample(x0, Math.min(y0 + 1, image.height - 1)) * (1 - fx) + sample(Math.min(x0 + 1, image.width - 1), Math.min(y0 + 1, image.height - 1)) * fx) * fy;
    }
  }
  const smooth = new Uint8Array(rgb.length);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) for (let c = 0; c < 3; c++) {
    let value = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) value += rgb[((y + dy) * width + x + dx) * 3 + c];
    smooth[(y * width + x) * 3 + c] = Math.round(value / 9);
  }
  const gradient = new Uint16Array(size);
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) for (let c = 0; c < 3; c++) {
    const at = (dx: number, dy: number) => smooth[((y + dy) * width + x + dx) * 3 + c];
    const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
    const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
    gradient[y * width + x] = Math.max(gradient[y * width + x], Math.abs(gx), Math.abs(gy));
  }
  const candidates: ButtonEdge[] = [];
  const labels = new Int32Array(size), queue = new Int32Array(size);
  for (const threshold of [32, 64, 112, 192]) {
    labels.fill(0);
    let label = 0;
    for (let start = 0; start < size; start++) {
      if (labels[start] || gradient[start] < threshold) continue;
      label++;
      let head = 0, tail = 1, left = width, top = height, right = 0, bottom = 0;
      queue[0] = start; labels[start] = label;
      while (head < tail) {
        const pixel = queue[head++], x = pixel % width, y = Math.floor(pixel / width);
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy, next = ny * width + nx;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height || labels[next] || gradient[next] < threshold) continue;
          labels[next] = label; queue[tail++] = next;
        }
      }
      const w = right - left + 1, h = bottom - top + 1;
      if (w < Math.max(10, width * 0.035) || h < Math.max(10, height * 0.025) || w > width * 0.9 || h > height * 0.9 ||
        w / h < 0.35 || w / h > 5.5 || tail < (w + h) * 0.9) continue;
      const band = Math.max(1, Math.round(Math.min(w, h) * 0.12));
      const coverage = (vertical: boolean, end: boolean) => {
        const from = Math.ceil((vertical ? top : left) + (vertical ? h : w) * 0.15);
        const to = Math.floor((vertical ? bottom : right) - (vertical ? h : w) * 0.15);
        const edge = vertical ? end ? right : left : end ? bottom : top;
        let hits = 0;
        for (let along = from; along <= to; along++) for (let across = 0; across <= band; across++) {
          const position = edge + (end ? -across : across);
          if (labels[vertical ? along * width + position : position * width + along] === label) { hits++; break; }
        }
        return hits / Math.max(1, to - from + 1);
      };
      const quality = Math.min(coverage(true, false), coverage(true, true), coverage(false, false), coverage(false, true));
      if (quality < 0.78) continue;
      const candidate = { left, top, right: right + 1, bottom: bottom + 1, quality };
      const duplicate = candidates.findIndex((other) => {
        const intersection = Math.max(0, Math.min(candidate.right, other.right) - Math.max(left, other.left)) *
          Math.max(0, Math.min(candidate.bottom, other.bottom) - Math.max(top, other.top));
        const area = (other.right - other.left) * (other.bottom - other.top);
        return intersection / (w * h + area - intersection) > 0.65;
      });
      if (duplicate < 0) {
        if (candidates.length >= MAX_POINT_REGIONS * 4) return [];
        candidates.push(candidate);
      }
      else if (w * h > (candidates[duplicate].right - candidates[duplicate].left) * (candidates[duplicate].bottom - candidates[duplicate].top)) candidates[duplicate] = candidate;
    }
  }
  let best: ButtonEdge[] = [], bestScore = 0;
  for (const seed of candidates) {
    const sw = seed.right - seed.left, sh = seed.bottom - seed.top;
    const family = candidates.filter((candidate) => {
      const wr = (candidate.right - candidate.left) / sw, hr = (candidate.bottom - candidate.top) / sh;
      return wr >= 0.72 && wr <= 3.3 && hr >= 0.72 && hr <= 1.35 ||
        wr >= 0.72 && wr <= 1.35 && hr >= 1.65 && hr <= 2.35;
    }).sort((a, b) => b.quality - a.quality || (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top));
    const buttons: ButtonEdge[] = [];
    for (const candidate of family) {
      if (buttons.some((other) => candidate.left < other.right && candidate.right > other.left && candidate.top < other.bottom && candidate.bottom > other.top)) continue;
      buttons.push(candidate);
    }
    if (buttons.length < 2 || buttons.length > MAX_POINT_REGIONS) continue;
    const score = buttons.reduce((total, button) => total + (button.right - button.left) * (button.bottom - button.top) * button.quality, 0) * Math.sqrt(buttons.length);
    if (score > bestScore) { best = buttons; bestScore = score; }
  }
  // Detection uses only the picture, before any secret sequence exists. Always export the confirmed full layout.
  return best.length ? normalizePointRegions(best.sort((a, b) => a.top - b.top || a.left - b.left)
    .map((button) => ({ left: button.left / width, top: button.top / height, right: button.right / width, bottom: button.bottom / height }))) : [];
}
