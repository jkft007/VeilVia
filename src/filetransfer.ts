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

export function filesForInput(files: readonly File[], input: Pick<HTMLInputElement, 'accept' | 'multiple'>): File[] {
  if (!files.length) throw new Error('Drop actual files here, not folders, filenames or links.');
  if (!input.multiple && files.length > 1) throw new Error('Drop one file at a time here.');
  const accepted = input.accept.toLowerCase().split(',').map((type) => type.trim()).filter(Boolean);
  for (const file of files) {
    const name = file.name.toLowerCase(), mime = file.type.toLowerCase();
    const matches = !accepted.length || accepted.some((type) => {
      if (type === '*/*' || mime === type) return true;
      if (type.startsWith('.')) return name.endsWith(type);
      if (type.endsWith('/*') && mime.startsWith(type.slice(0, -1))) return true;
      if (mime && mime !== 'application/octet-stream') return false;
      return type === 'image/*' && /\.(?:avif|bmp|gif|heic|heif|ico|jfif|jpe?g|png|svg|tiff?|webp)$/.test(name) ||
        type === 'text/plain' && /\.(?:txt|text|log)$/.test(name);
    });
    if (!matches) throw new Error(`"${file.name}" is not a supported file for this area. Choose ${input.accept}.`);
  }
  return [...files];
}

export function initFileDrop(input: HTMLInputElement, zone: HTMLElement): void {
  if (input.dataset.fileDropReady) return;
  input.dataset.fileDropReady = 'true';
  zone.classList.add('file-drop');
  const hint = document.createElement('p');
  hint.className = 'hint file-drop-hint';
  hint.textContent = `You can also drag and drop ${input.multiple ? 'files' : 'a file'} here.`;
  const note = document.createElement('p');
  note.className = 'hint';
  note.setAttribute('role', 'status');
  note.hidden = true;
  zone.append(hint, note);
  let depth = 0;
  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const locked = () => input.matches(':disabled') || !!input.closest('[aria-busy="true"]');
  const reset = () => { depth = 0; zone.classList.remove('over'); };
  const feedback = (message: string, error = false) => {
    note.textContent = message;
    note.classList.toggle('error', error);
    note.hidden = false;
  };
  input.addEventListener('change', () => { note.hidden = true; });
  zone.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault(); event.stopPropagation();
    depth++;
    zone.classList.toggle('over', !locked());
  });
  zone.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault(); event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = locked() ? 'none' : 'copy';
    zone.classList.toggle('over', !locked());
  });
  zone.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) reset();
  });
  zone.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault(); event.stopPropagation(); reset();
    if (locked()) return feedback('Wait for the current operation before dropping another file.', true);
    try {
      const data = event.dataTransfer!;
      if (Array.from(data.items).some((item) => item.webkitGetAsEntry?.()?.isDirectory)) throw new Error('Drop files, not folders.');
      const files = filesForInput(Array.from(data.files), input);
      const transfer = new DataTransfer();
      for (const file of files) transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      feedback(files.length === 1 ? `Dropped ${files[0].name}.` : `Dropped ${files.length} files.`);
    } catch (error) {
      feedback(error instanceof Error ? error.message : String(error), true);
    }
  });
  document.addEventListener('dragend', reset);
}

export function initFileDrops(): void {
  for (const zone of document.querySelectorAll<HTMLElement>('[data-file-drop]')) {
    const input = document.getElementById(zone.dataset.fileDrop!);
    if (input instanceof HTMLInputElement && input.type === 'file') initFileDrop(input, zone);
  }
  // An unhandled file drop must not navigate away and discard local work.
  for (const type of ['dragover', 'drop']) document.addEventListener(type, (event) => {
    const drag = event as DragEvent;
    if (!Array.from(drag.dataTransfer?.types ?? []).includes('Files')) return;
    drag.preventDefault();
    if (drag.dataTransfer) drag.dataTransfer.dropEffect = 'none';
  });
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
