import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { choosePointPhoto, loadPointPhoto, PICTURE_THEMES } from '../src/pointpictures';

afterEach(() => vi.unstubAllGlobals());

describe('realistic themed point pictures', () => {
  it.each(PICTURE_THEMES)('$label selects only its own photographs and avoids the last successful picture', (theme) => {
    const choice = `theme:${theme.key}`;
    expect(choosePointPhoto(choice, undefined, () => 0)).toEqual(theme.photos[0]);
    expect(choosePointPhoto(choice, undefined, () => 0.99999)).toEqual(theme.photos.at(-1));
    for (const previous of theme.photos) {
      const next = choosePointPhoto(choice, previous.file, () => 0);
      expect(theme.photos).toContain(next);
      expect(next.file).not.toBe(previous.file);
    }
  });

  it('does not interpret old reveal effects or unknown themes as photographs', () => {
    for (const choice of ['sleigh', 'matrix', 'theme:action', 'theme:unknown', '']) {
      expect(() => choosePointPhoto(choice)).toThrow('Choose a picture theme.');
    }
  });

  it('ships every selected photograph with the site instead of relying on an external image service', () => {
    const files = PICTURE_THEMES.flatMap((theme) => theme.photos.map((photo) => photo.file));
    expect(new Set(files).size).toBe(files.length);
    for (const file of files) {
      expect(file).toMatch(/^[a-z0-9-]+\.jpg$/);
      const bytes = readFileSync(new URL(`../public/point-pictures/${file}`, import.meta.url));
      expect([...bytes.subarray(0, 2)]).toEqual([255, 216]);
      expect(bytes.length).toBeGreaterThan(10000);
    }
  });

  function imageEnvironment(width: number, height: number, fails = false) {
    let src = '';
    const drawImage = vi.fn();
    const data = new Uint8ClampedArray([10, 20, 30, 255]);
    vi.stubGlobal('Image', class {
      naturalWidth = width;
      naturalHeight = height;
      onload?: () => void;
      onerror?: () => void;
      set src(value: string) { src = value; queueMicrotask(() => fails ? this.onerror?.() : this.onload?.()); }
    });
    vi.stubGlobal('document', {
      baseURI: 'https://example.test/VeilVia/#hide',
      createElement: () => ({ width: 0, height: 0, getContext: () => ({
        fillRect() {}, drawImage, getImageData: () => ({ data }),
      }) }),
    });
    return { drawImage, data, src: () => src };
  }

  it.each([[1920, 1080, 1280, 720], [1080, 1920, 720, 1280], [640, 480, 640, 480]])(
    'loads %sx%s from the site and preserves the whole photo at %sx%s',
    async (width, height, expectedWidth, expectedHeight) => {
      const env = imageEnvironment(width, height);
      const result = await loadPointPhoto(PICTURE_THEMES[0].photos[0]);
      expect(env.src()).toBe('https://example.test/VeilVia/point-pictures/christmas-decorations.jpg');
      expect(result).toEqual({ width: expectedWidth, height: expectedHeight, data: env.data });
      expect(env.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, expectedWidth, expectedHeight);
    },
  );

  it('reports an unavailable or empty photo instead of returning an unusable point image', async () => {
    imageEnvironment(1280, 960, true);
    await expect(loadPointPhoto(PICTURE_THEMES[0].photos[0])).rejects.toThrow('Could not load the themed photo.');
    imageEnvironment(0, 0);
    await expect(loadPointPhoto(PICTURE_THEMES[0].photos[0])).rejects.toThrow('The themed photo is empty.');
  });
});
