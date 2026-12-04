import { describe, expect, it, vi } from 'vitest';
import { openPayload, sealPayload, WrongPassphraseError } from '../src/crypto';
import { crc32, FLAG_ANIM, MODE_CODEART, parsePacket } from '../src/packet';
import { idToStyle, playReveal, STYLES, styleToId } from '../src/reveal-anim';
import { chooseRevealStyle, NO_ANIM, revealChoiceToId, THEMES } from '../src/reveal-styles';
import { assemble, splitPacket } from '../src/split';

describe('frozen reveal library pictures', () => {
  function canvasEnvironment() {
    const paint = vi.fn();
    const gradient = { addColorStop() {} };
    const context = new Proxy({
      fillRect: paint,
      measureText: (text: string) => ({ width: text.length * 10 }),
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
    }, { get: (target, key) => key in target ? Reflect.get(target, key) : () => {} });
    const makeCanvas = () => ({
      width: 1024, height: 768, dataset: {},
      getContext: () => context,
      getBoundingClientRect: () => ({ width: 600, height: 300 }),
    }) as unknown as HTMLCanvasElement;
    const frames = vi.fn();
    vi.stubGlobal('window', { devicePixelRatio: 3 });
    vi.stubGlobal('document', { createElement: makeCanvas });
    vi.stubGlobal('requestAnimationFrame', frames);
    return { canvas: makeCanvas(), frames, paint };
  }

  it('renders a complete still immediately at the requested pixel size without starting an animation', async () => {
    const { canvas, frames, paint } = canvasEnvironment();
    try {
      const handle = playReveal({ canvas, source: canvas, text: 'VEILVIA\nPICTURE PASSCODE', mode: 'stego', reduceMotion: false, style: 'christmastree', still: true });
      await handle.done;
      expect([canvas.width, canvas.height]).toEqual([1024, 768]);
      expect(paint).toHaveBeenCalled();
      expect(frames).not.toHaveBeenCalled();
      const calls = paint.mock.calls.length;
      handle.skip();
      expect(paint.mock.calls.length).toBe(calls);
    } finally { vi.unstubAllGlobals(); }
  });

  it('preserves animated reveal sizing and scheduling when not making a still picture', async () => {
    const { canvas, frames } = canvasEnvironment();
    try {
      const handle = playReveal({ canvas, source: canvas, text: 'A secret', mode: 'stego', reduceMotion: false, style: 'christmastree' });
      expect([canvas.width, canvas.height]).toEqual([1800, 900]);
      expect(frames).toHaveBeenCalledOnce();
      frames.mock.calls[0][0](performance.now() + 60000);
      await handle.done;
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('reveal animation stored with the image', () => {
  it('round-trips the sender choice for text and files, and is absent when none was chosen', async () => {
    const id = styleToId('fireworks');
    const t = await sealPayload({ kind: 'text', text: 'hello 🎆' }, 'pw', MODE_CODEART, undefined, id);
    expect(parsePacket(t).hasAnim).toBe(true);
    const o = await openPayload(t, 'pw');
    expect(o).toMatchObject({ kind: 'text', text: 'hello 🎆' });
    expect(idToStyle(o.anim)).toBe('fireworks');

    const data = new Uint8Array([1, 2, 3, 4, 5]);
    const f = await openPayload(await sealPayload({ kind: 'file', name: 'a.bin', data }, 'pw', MODE_CODEART, undefined, styleToId('moon')), 'pw');
    expect(f.kind === 'file' && f.name === 'a.bin' && [...f.data].join()).toBe('1,2,3,4,5');
    expect(idToStyle(f.anim)).toBe('moon');

    const plain = await sealPayload({ kind: 'text', text: 'no animation' }, 'pw', MODE_CODEART);
    expect(parsePacket(plain).hasAnim).toBe(false);
    const p = await openPayload(plain, 'pw');
    expect(p).toEqual({ kind: 'text', text: 'no animation' });
    expect(idToStyle(p.anim)).toBeUndefined();
  });

  it('keeps every style id stable and unique, and ignores unknown ids from a newer version', () => {
    expect(new Set(STYLES).size).toBe(STYLES.length);
    STYLES.forEach((s) => expect(idToStyle(styleToId(s))).toBe(s));
    expect(styleToId('matrix')).toBe(1); // ids are stored in images: never reorder
    expect(styleToId('wizard')).toBe(30);
    expect(STYLES.slice(30, 85)).toEqual(['minions', 'snowglobe', 'rocket', 'lightning', 'helicopters', 'banner', 'balloons', 'quill', 'dominoes', 'treasure', 'paperplanes', 'ghosts', 'seance', 'poltergeist', 'haunted', 'dragon', 'panther', 'roadrunner', 'genie', 'fartgun', 'arrows', 'tiles', 'witches', 'redarrows', 'pirate', 'fogwriter', 'whale', 'submarine', 'bomber', 'kraken', 'thor', 'spiders', 'hatdance', 'lasers', 'earthquake', 'volcano', 'emoji', 'sharks', 'broomball', 'zombies', 'dissolve', 'sandfall', 'blackhole', 'hammersmash', 'shatter', 'burnaway', 'shredder', 'melt', 'rainwash', 'acidrain', 'icemelt', 'shaken', 'footsmash', 'builder', 'oddbods']);
    expect(STYLES.slice(85)).toEqual(['snowfall', 'giftwrap', 'christmastree', 'sleigh']);
    expect(idToStyle(250)).toBeUndefined();
    expect(idToStyle(0)).toBeUndefined();
  });

  it('is authenticated: adding or removing the flag breaks decryption', async () => {
    const withAnim = await sealPayload({ kind: 'text', text: 'x' }, 'pw', MODE_CODEART, undefined, 3);
    const t = withAnim.slice();
    t[3] &= ~FLAG_ANIM; // pretend there is no animation byte
    new DataView(t.buffer).setUint32(t.length - 4, crc32(t.subarray(0, t.length - 4)));
    await expect(openPayload(t, 'pw')).rejects.toBeInstanceOf(WrongPassphraseError);

    const without = await sealPayload({ kind: 'text', text: 'x' }, 'pw', MODE_CODEART);
    const u = without.slice();
    u[3] |= FLAG_ANIM;
    new DataView(u.buffer).setUint32(u.length - 4, crc32(u.subarray(0, u.length - 4)));
    await expect(openPayload(u, 'pw')).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('survives splitting across several images', async () => {
    let s = 7; // incompressible bytes, so the packet really is larger than one frame
    const data = new Uint8Array(3000).map(() => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24);
    const pkt = await sealPayload({ kind: 'file', name: 'big.bin', data }, 'pw', MODE_CODEART, undefined, styleToId('curtain'));
    const parts = splitPacket(pkt, 700);
    expect(parts.length).toBeGreaterThan(1);
    const asm = assemble(parts);
    expect(asm.state).toBe('complete');
    if (asm.state !== 'complete') return;
    const o = await openPayload(asm.packet, 'pw');
    expect(idToStyle(o.anim)).toBe('curtain');
  });
});

describe('reveal themes', () => {
  it('groups every effect exactly once without using effect or no-animation ids for themes', () => {
    const grouped = THEMES.flatMap((theme) => theme.styles);
    expect([...grouped].sort()).toEqual([...STYLES].sort());
    expect(Object.fromEntries(THEMES.map((theme) => [theme.key, theme.id]))).toEqual({
      christmas: 224, classic: 225, celebration: 226, magic: 227, spooky: 228,
      travel: 229, nature: 230, playful: 231, action: 232,
    });
    expect(new Set(THEMES.map((theme) => theme.id)).size).toBe(THEMES.length);
    expect(THEMES.every((theme) => theme.styles.length && theme.id > STYLES.length && theme.id < NO_ANIM)).toBe(true);
  });

  it('stores the theme, not a preselected effect, in encrypted text and file payloads', async () => {
    const theme = THEMES.find((entry) => entry.key === 'christmas')!;
    const id = revealChoiceToId('theme:christmas');
    for (const payload of [{ kind: 'text', text: 'Merry Christmas' } as const, { kind: 'file', name: 'gift.bin', data: new Uint8Array([0, 17, 255]) } as const]) {
      const restored = await openPayload(await sealPayload(payload, 'theme pass', MODE_CODEART, undefined, id), 'theme pass');
      expect(restored).toMatchObject({ ...payload, anim: theme.id });
      expect(chooseRevealStyle('auto', restored.anim, () => 0)).toBe(theme.styles[0]);
      expect(chooseRevealStyle('auto', restored.anim, () => 0.99999)).toBe(theme.styles.at(-1));
    }
  });

  it('allows recipient theme and individual overrides, and chooses again for a theme on replay', () => {
    const christmas = THEMES.find((theme) => theme.key === 'christmas')!;
    const spooky = THEMES.find((theme) => theme.key === 'spooky')!;
    expect(chooseRevealStyle('theme:spooky', christmas.id, () => 0)).toBe(spooky.styles[0]);
    expect(chooseRevealStyle('giftwrap', spooky.id, () => 0)).toBe('giftwrap');
    expect(chooseRevealStyle('theme:christmas', styleToId('matrix'), () => 0)).toBe(christmas.styles[0]);
    expect(chooseRevealStyle('theme:christmas', styleToId('matrix'), () => 0.99999)).toBe(christmas.styles.at(-1));
    for (const theme of THEMES) for (let i = 0; i < theme.styles.length; i++) {
      expect(chooseRevealStyle(`theme:${theme.key}`, undefined, () => (i + 0.5) / theme.styles.length)).toBe(theme.styles[i]);
    }
  });

  it('preserves individual choices and falls back safely for old or unknown choices', () => {
    expect(revealChoiceToId('fireworks')).toBe(styleToId('fireworks'));
    expect(revealChoiceToId('auto')).toBe(0);
    expect(revealChoiceToId('theme:future')).toBe(0);
    expect(chooseRevealStyle('auto', styleToId('moon'))).toBe('moon');
    expect(chooseRevealStyle('theme:future', styleToId('moon'))).toBe('moon');
    expect(chooseRevealStyle('auto', 250)).toBeUndefined();
    expect(chooseRevealStyle('auto')).toBeUndefined();
    expect(chooseRevealStyle('auto', NO_ANIM)).toBeUndefined();
  });
});

describe('"no nonsense": show the message with no animation', () => {
  it('is stored with the image like an animation choice, and is not a style', async () => {
    const t = await sealPayload({ kind: 'text', text: 'plain and simple' }, 'pw', MODE_CODEART, undefined, NO_ANIM);
    const o = await openPayload(t, 'pw');
    expect(o).toMatchObject({ text: 'plain and simple', anim: NO_ANIM });
    expect(idToStyle(o.anim)).toBeUndefined();
    expect(STYLES.length).toBeLessThan(NO_ANIM);
  });
});
