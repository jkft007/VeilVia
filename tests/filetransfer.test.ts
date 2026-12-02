import { describe, expect, it } from 'vitest';
import { decryptDetachedFile, encryptDetachedFile } from '../src/filecrypto';
import { decodeEncryptedFileBase64, encodeEncryptedFileBase64, fileFromClipboardData } from '../src/filetransfer';

describe('Base64 encrypted files', () => {
  it('roundtrips exact encrypted bytes across Base64 chunk boundaries, including email line breaks', async () => {
    const original = Uint8Array.from({ length: 1024 * 1024 + 19 }, (_, i) => (Math.imul(i, 7919) >>> 3) & 255);
    const encrypted = await encryptDetachedFile(new Blob([original]), 'attachment.bin', 'transport code');
    const text = await encodeEncryptedFileBase64(encrypted.file);
    expect(text).toBe(Buffer.from(await encrypted.file.arrayBuffer()).toString('base64'));
    const wrapped = text.match(/.{1,76}/g)!.join('\r\n');
    const decoded = await decodeEncryptedFileBase64(wrapped);
    expect(Buffer.compare(Buffer.from(await decoded.arrayBuffer()), Buffer.from(await encrypted.file.arrayBuffer()))).toBe(0);
    const result = await decryptDetachedFile(decoded, encrypted.keyPacket, 'transport code');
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
