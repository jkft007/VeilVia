import { describe, expect, it } from 'vitest';
import { decryptDetachedFile, encryptDetachedFile } from '../src/filecrypto';
import { decodeEncryptedFileBase64, encodeEncryptedFileBase64, fileFromClipboardData, filesForInput } from '../src/filetransfer';

describe('Base64 encrypted files', () => {
  it('roundtrips exact encrypted bytes across Base64 chunk boundaries, including email line breaks', async () => {
    const original = Uint8Array.from({ length: 1024 * 1024 + 19 }, (_, i) => (Math.imul(i, 7919) >>> 3) & 255);
    const message = 'A private note accompanying the Base64 file';
    const encrypted = await encryptDetachedFile(new Blob([original]), 'attachment.bin', 'transport code', undefined, undefined, undefined, undefined, message);
    const text = await encodeEncryptedFileBase64(encrypted.file);
    expect(text).toBe(Buffer.from(await encrypted.file.arrayBuffer()).toString('base64'));
    const wrapped = text.match(/.{1,76}/g)!.join('\r\n');
    const decoded = await decodeEncryptedFileBase64(wrapped);
    expect(Buffer.compare(Buffer.from(await decoded.arrayBuffer()), Buffer.from(await encrypted.file.arrayBuffer()))).toBe(0);
    const result = await decryptDetachedFile(decoded, encrypted.keyPacket, 'transport code');
    expect(result.message).toBe(message);
    expect(Buffer.compare(Buffer.from(await result.file.arrayBuffer()), original)).toBe(0);
    const dataUrl = await decodeEncryptedFileBase64(`data:application/octet-stream;base64,${text}`);
    expect(dataUrl.size).toBe(encrypted.file.size);
  });

  it('rejects links, filenames, non-file data and invalid or incomplete Base64', async () => {
    for (const text of ['', 'https://example.com/file.vvfile', 'file.vvfile', 'AAA', 'A===', 'AA=A', '####', btoa('not an encrypted file')]) {
      await expect(decodeEncryptedFileBase64(text)).rejects.toThrow();
    }
    const encrypted = await encryptDetachedFile(new Blob(['contents']), 'file.txt', 'code');
    const encoded = await encodeEncryptedFileBase64(encrypted.file);
    const truncated = await decodeEncryptedFileBase64(encoded.slice(0, -4));
    await expect(decryptDetachedFile(truncated, encrypted.keyPacket, 'code')).rejects.toThrow(/damaged/);
  });
});

describe('attachment clipboard data', () => {
  const transfer = (files: File[], items: Array<{ kind: string; getAsFile: () => File | null }> = []) => ({ files, items }) as unknown as DataTransfer;
  it('uses actual file bytes and preserves the filename, including clipboard-item fallback', async () => {
    const file = new File([new Uint8Array([0, 255, 13, 10])], 'email-attachment.pdf', { type: 'application/pdf' });
    expect(fileFromClipboardData(transfer([file]))).toBe(file);
    expect(fileFromClipboardData(transfer([], [{ kind: 'file', getAsFile: () => file }]))).toBe(file);
    expect(await fileFromClipboardData(transfer([file]))!.arrayBuffer()).toEqual(await file.arrayBuffer());
  });

  it('never treats copied text or links as files, and rejects multiple attachments', () => {
    expect(fileFromClipboardData(null)).toBeNull();
    expect(fileFromClipboardData(transfer([], [{ kind: 'string', getAsFile: () => null }]))).toBeNull();
    const file = new File(['bytes'], 'file.txt');
    expect(() => fileFromClipboardData(transfer([file, file]))).toThrow(/one file/);
  });
});

describe('dropped files', () => {
  const image = new File([new Uint8Array([0, 255, 13, 10])], 'Original.PNG', { type: 'image/png' });
  const json = new File(['{"keys":[]}'], 'backup.json', { type: 'application/json' });
  it('preserves actual files, names, order and bytes, including multi-image reveals', async () => {
    const dropped = filesForInput([image, image], { accept: 'image/*,.heic,.heif', multiple: true });
    expect(dropped).toEqual([image, image]);
    expect(dropped[0]).toBe(image);
    expect(await dropped[0].arrayBuffer()).toEqual(await image.arrayBuffer());
    expect(filesForInput([json], { accept: '', multiple: false })).toEqual([json]);
    expect(filesForInput([json], { accept: '.json,application/json', multiple: false })).toEqual([json]);
  });
  it('accepts supported extensions without MIME types, including HEIC and encrypted files', () => {
    for (const name of ['picture.PNG', 'picture.HEIC', 'picture.heif', 'photo.jpg']) {
      expect(filesForInput([new File(['bytes'], name)], { accept: 'image/*,.heic,.heif', multiple: false })[0].name).toBe(name);
    }
    expect(filesForInput([new File(['VVFILE01'], 'secret.VVFILE')], { accept: '.vvfile,application/octet-stream', multiple: false })).toHaveLength(1);
    expect(filesForInput([new File(['backup'], 'key.txt')], { accept: '.json,application/json,text/plain', multiple: false })).toHaveLength(1);
  });
  it('rejects empty or multiple single-file drops and validates the whole batch before selection', () => {
    expect(() => filesForInput([], { accept: '', multiple: false })).toThrow(/actual files/);
    expect(() => filesForInput([image, json], { accept: '', multiple: false })).toThrow(/one file/);
    expect(() => filesForInput([image, json], { accept: 'image/*', multiple: true })).toThrow(/backup.json/);
    expect(() => filesForInput([new File(['not a PNG'], 'backup.png.exe')], { accept: '.png,image/png', multiple: false })).toThrow(/not a supported/);
    expect(() => filesForInput([image], { accept: '.json,application/json', multiple: false })).toThrow(/not a supported/);
  });
});
