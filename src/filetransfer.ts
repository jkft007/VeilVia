const ENCODE_CHUNK = 3 * 256 * 1024;
const DECODE_CHUNK = 4 * 256 * 1024;

export async function encodeEncryptedFileBase64(file: Blob): Promise<string> {
  const parts: string[] = [];
  for (let offset = 0; offset < file.size; offset += ENCODE_CHUNK) {
    const bytes = new Uint8Array(await file.slice(offset, offset + ENCODE_CHUNK).arrayBuffer());
    const binary: string[] = [];
    for (let i = 0; i < bytes.length; i += 8192) binary.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    parts.push(btoa(binary.join('')));
  }
  return parts.join('');
}

export async function decodeEncryptedFileBase64(text: string): Promise<Blob> {
  const encoded = text.trim().replace(/^data:[^,]*;base64,/i, '').replace(/\s/g, '');
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('Paste the complete Base64 encrypted file, without email text or links.');
  }
  const parts: BlobPart[] = [];
  try {
    for (let offset = 0; offset < encoded.length; offset += DECODE_CHUNK) {
      parts.push(Uint8Array.from(atob(encoded.slice(offset, offset + DECODE_CHUNK)), (c) => c.charCodeAt(0)).buffer);
    }
  } catch {
    throw new Error('The Base64 data is invalid or incomplete.');
  }
  const blob = new Blob(parts, { type: 'application/octet-stream' });
  if (!/^VVFILE0[12]$/.test(await blob.slice(0, 8).text())) {
    throw new Error('This Base64 data is not a VeilVia encrypted file.');
  }
  return blob;
}

export function fileFromClipboardData(data: DataTransfer | null): File | null {
  if (!data) return null;
  const files = Array.from(data.files);
  if (!files.length) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  if (files.length > 1) throw new Error('Paste one file at a time.');
  return files[0] ?? null;
}

/** Attachment bytes are not exposed by every mail app; text, links and filenames are never treated as files. */
export function initFilePaste(inputId: string, zoneId: string, buttonId: string, status: (text: string, error?: boolean) => void): void {
  const input = document.getElementById(inputId) as HTMLInputElement;
  const zone = document.getElementById(zoneId)!;
  const button = document.getElementById(buttonId) as HTMLButtonElement;
  const missing = 'No file bytes were available. Copy the actual attachment and press Ctrl+V in the paste area, or download it and choose the file. A copied filename or email link is not the file.';
  const receive = (file: File) => {
    if (input.disabled) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    status(`Pasted ${file.name}. Its bytes will be processed locally.`);
  };
  zone.addEventListener('paste', (event) => {
    if (input.disabled) return;
    try {
      const file = fileFromClipboardData(event.clipboardData);
      if (!file) return status(missing, true);
      event.preventDefault();
      event.stopPropagation();
      receive(file);
    } catch (e) { status((e as Error).message, true); }
  });
  button.onclick = async () => {
    if (input.disabled) return;
    try {
      if (!navigator.clipboard?.read) throw new Error(missing);
      const items = await navigator.clipboard.read();
      const files: File[] = [];
      for (const item of items) {
        const type = item.types.find((t) => /^(?:web )?(?:image|application)\//.test(t));
        if (!type) continue;
        const blob = await item.getType(type);
        const mime = type.replace(/^web /, '');
        const name = mime === 'image/png' ? 'clipboard.png' : mime === 'application/pdf' ? 'clipboard.pdf' : 'clipboard-file';
        files.push(new File([blob], name, { type: mime }));
      }
      if (files.length !== 1) throw new Error(files.length ? 'Paste one file at a time.' : missing);
      receive(files[0]);
    } catch {
      status(`Clipboard access was unavailable or blocked. ${missing}`, true);
      zone.focus();
    }
  };
}
