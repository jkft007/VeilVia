import { describe, expect, it } from 'vitest';
import { ExpiredError, openPayload, sealPayload, WrongPassphraseError } from '../src/crypto';
import { DEFAULT_IMAGE_POLICY, ImageBudget, ImageLockedError } from '../src/imagepolicy';
import { readPngPolicy, writePngPolicy } from '../src/imagepolicy-png';
import { crc32, MODE_CODEART, parsePacket } from '../src/packet';
import { generateKeyPair, importIdentity } from '../src/pubkey';
import { memoryStore } from '../src/throttle';
import { findPhoto, hidePhoto } from '../src/photo';

const pass = 'orchard violet lantern maple walnut river';
const text = { kind: 'text', text: 'limits are authenticated; clients still enforce them locally' } as const;
const policy = { attempts: 5, loads: 10, expires: 0 };
const repair = (packet: Uint8Array) => {
  new DataView(packet.buffer, packet.byteOffset).setUint32(packet.length - 4, crc32(packet.subarray(0, -4)));
  return packet;
};

describe('authenticated image access policies', () => {
  it('roundtrips passphrase, secondary-passcode and public-key packets with public/private signatures', async () => {
    const signing = await generateKeyPair('ed25519');
    const signer = await importIdentity(signing.type, signing.raw, signing.pkcs8);
    for (const type of ['x25519', 'p256'] as const) {
      const pair = await generateKeyPair(type);
      const identity = await importIdentity(type, pair.raw, pair.pkcs8);
      for (const visibility of ['public', 'private'] as const) {
        const packet = await sealPayload(text, pass, MODE_CODEART, undefined, 0, 0, '', 30, [pair], true, signer, visibility, policy);
        expect(parsePacket(packet).policy).toEqual(policy);
        for (const [code, identities] of [[pass, []], ['', [identity]]] as const) {
          expect(await openPayload(packet, code, Date.now(), [...identities], signer)).toMatchObject({ ...text, readSecs: 30, sender: { raw: signer.raw } });
        }
      }
    }
    const packet = await sealPayload(text, pass, MODE_CODEART, undefined, 0, 0, 'secondary passcode', 0, [], false, undefined, 'public', policy);
    expect(await openPayload(packet, 'secondary passcode')).toMatchObject(text);
    expect(await openPayload(packet, pass)).toMatchObject(text);
    for (const kdf of [{ type: 'pbkdf2' }, { type: 'argon2id', memLog2: 10, iterations: 1 }] as const) {
      const signed = await sealPayload(text, pass, MODE_CODEART, kdf, 0, 0, '', 0, [], false, signer, 'private', policy);
      expect(await openPayload(signed, pass, Date.now(), [], signer)).toMatchObject({ ...text, sender: { raw: signer.raw } });
    }
  });

  it.each(['dct', 'lsb'] as const)('preserves authenticated policies in existing %s photo packaging', async (kind) => {
    const cover = { width: 640, height: 448, data: Uint8ClampedArray.from({ length: 640 * 448 * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 13 + 73) % 256) };
    const packet = await sealPayload(text, pass, MODE_CODEART, undefined, 0, 0, '', 0, [], false, undefined, 'public', policy);
    const image = await hidePhoto(kind, cover, [{ pass, packet }]);
    const found = await findPhoto(kind, image, pass, (frame) => { parsePacket(frame); });
    expect(parsePacket(found.frame).policy).toEqual(policy);
    expect(await openPayload(found.frame, found.pass)).toMatchObject(text);
  });

  it('authenticates limits and rejects stripping them or extending expiry even with repaired checksums', async () => {
    const deadline = Math.floor(Date.now() / 1000) + 3600;
    const packet = await sealPayload(text, pass, MODE_CODEART, undefined, 0, 0, '', 0, [], false, undefined, 'public', { ...policy, expires: deadline });
    expect(await openPayload(packet, pass)).toMatchObject({ ...text, expires: deadline });
    for (const offset of [5, 6, 10]) {
      const changed = packet.slice();
      changed[offset] ^= 1;
      await expect(openPayload(repair(changed), pass)).rejects.toThrow();
    }
    const stripped = new Uint8Array(packet.length - 7);
    stripped.set([0x53, 0x54, packet[4], packet[3]]);
    stripped.set(packet.subarray(11, -4), 4);
    await expect(openPayload(repair(stripped), pass)).rejects.toBeInstanceOf(WrongPassphraseError);
    await expect(openPayload(packet, pass, deadline * 1000)).rejects.toBeInstanceOf(ExpiredError);
  });

  it('finds policy hints in PNGs with hundreds of chunks and ignores corrupted hints', async () => {
    const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' });
    expect(await readPngPolicy(png)).toBeUndefined();
    const ancillary = new Uint8Array(12);
    ancillary.set([116, 101, 83, 84], 4);
    new DataView(ancillary.buffer).setUint32(8, crc32(ancillary.subarray(4, 8)));
    const manyChunks = new Blob([png.slice(0, 33), ...Array.from({ length: 600 }, () => ancillary), png.slice(33)], { type: 'image/png' });
    const encoded = writePngPolicy(manyChunks, policy);
    expect(await readPngPolicy(encoded)).toEqual(policy);
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    bytes[33 + 10] ^= 1;
    expect(await readPngPolicy(new Blob([bytes]))).toBeUndefined();
  });
});

describe('local attempt and session-load budgets', () => {
  it('does not reset failed guesses across loads, successful reads or browser reloads', () => {
    const persistent = memoryStore();
    const session = memoryStore();
    let budget = new ImageBudget(persistent, session);
    const defaults = { ...DEFAULT_IMAGE_POLICY };
    budget.load('image', defaults);
    budget.begin('image', defaults);
    const correct = budget.begin('image', defaults);
    correct();
    expect(budget.remaining('image', defaults)).toBe(2);
    budget = new ImageBudget(persistent, session);
    budget.load('image', defaults);
    budget.begin('image', defaults);
    budget.begin('image', defaults);
    expect(() => budget.begin('image', defaults)).toThrow(ImageLockedError);
    expect(() => new ImageBudget(persistent, memoryStore()).load('image', defaults)).toThrow(/unsuccessful/);
    expect(budget.remaining('different image', defaults)).toBe(3);
  });

  it.each([2, 10])('allows exactly %s session loads and keeps the last allowed load usable', (loads) => {
    const limits = { ...policy, loads };
    const persistent = memoryStore();
    const session = memoryStore();
    let budget = new ImageBudget(persistent, session);
    for (let i = 0; i < loads; i++) {
      budget = new ImageBudget(persistent, session);
      budget.load('image', limits);
      budget.begin('image', limits)();
    }
    expect(() => budget.load('image', limits)).toThrow(new RegExp(`${loads} loads`));
    expect(() => new ImageBudget(persistent, memoryStore()).load('image', limits)).not.toThrow();
    expect(() => budget.load('expired', { ...policy, expires: 100 }, 100000)).toThrow(/expired/);
    expect(() => budget.load('invalid', { ...policy, attempts: 0 })).toThrow(/Unsupported/);
  });

  it('enforces limits in memory even when browser storage is blocked', () => {
    const blocked = { getItem: () => { throw new Error(); }, setItem: () => { throw new Error(); }, removeItem: () => {} };
    const budget = new ImageBudget(blocked, blocked);
    const strict = { attempts: 1, loads: 1, expires: 0 };
    budget.load('a', strict);
    budget.begin('a', strict);
    expect(() => budget.load('a', strict)).toThrow(/unsuccessful/);
    budget.load('b', strict);
    expect(() => budget.load('b', strict)).toThrow(/loads/);
  });

  it('rechecks authenticated limits when a photo policy hint was removed or altered', () => {
    const budget = new ImageBudget(memoryStore(), memoryStore());
    const defaults = { ...DEFAULT_IMAGE_POLICY };
    budget.load('attempts', defaults);
    budget.begin('attempts', defaults);
    const refund = budget.begin('attempts', defaults);
    expect(() => budget.checkCurrent('attempts', { ...defaults, attempts: 1 }, true)).toThrow(/unsuccessful/);
    refund();
    budget.load('loads', defaults);
    budget.load('loads', defaults);
    expect(() => budget.checkCurrent('loads', { ...defaults, loads: 1 }, false)).toThrow(/loads/);
  });
});
