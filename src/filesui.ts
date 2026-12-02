import { decodeCodeArt, encodeCodeArt } from './codeart';
import { decryptDetachedFile, encryptDetachedFile } from './filecrypto';
import { blobToRgba, canvasToBlob, rgbaToCanvas } from './imageio';
import { strength } from './strength';

export function initFilesUi(siteBase: () => string): void {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const input = (id: string) => $<HTMLInputElement>(id);
  const status = (message: string, error = false) => {
    $('file-crypto-status').textContent = message;
    $('file-crypto-status').classList.toggle('error', error);
  };
  const urls = new Map<string, string>();
  let generation = 0;
  const clearDownload = (id: string) => {
    const url = urls.get(id);
    if (url) URL.revokeObjectURL(url);
    urls.delete(id);
    $<HTMLAnchorElement>(id).removeAttribute('href');
  };
  const setDownload = (id: string, blob: Blob, name: string) => {
    clearDownload(id);
    const url = URL.createObjectURL(blob);
    urls.set(id, url);
    const link = $<HTMLAnchorElement>(id);
    link.href = url;
    link.download = name;
  };
  const clearSent = () => {
    clearDownload('download-encrypted-file');
    clearDownload('download-key-image');
    $('file-key-preview').replaceChildren();
    $<HTMLTextAreaElement>('file-share-message').value = '';
    $('file-send-result').hidden = true;
  };
  const clearReceived = () => {
    clearDownload('download-decrypted-file');
    $('download-decrypted-file').textContent = 'Save decrypted file';
    $('file-receive-result').hidden = true;
  };
  const busy = (value: boolean) => {
    for (const control of $('panel-files').querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) control.disabled = value;
    $('panel-files').setAttribute('aria-busy', String(value));
  };
  const progress = (verb: string, current: number) => (done: number, total: number) => {
    if (current !== generation) throw new DOMException('Operation cleared', 'AbortError');
    status(`${verb} locally: ${total ? Math.floor(done / total * 100) : 100}%`);
  };
  const updateStrength = () => {
    const { level } = strength(input('file-key-passcode').value);
    $('file-key-strength').textContent = level === 'none' ? '' : level === 'weak'
      ? 'Too easy to guess. Use a longer passcode or explicitly accept the risk below.'
      : level === 'ok' ? 'Acceptable; longer is better.' : 'Strong.';
    $('file-key-weak-row').hidden = level !== 'weak';
    input('file-key-weak').checked = false;
  };
  input('file-key-passcode').addEventListener('input', () => { clearSent(); updateStrength(); });
  input('encrypt-file').addEventListener('change', clearSent);
  for (const id of ['decrypt-file', 'decrypt-key-image', 'decrypt-file-passcode']) {
    input(id).addEventListener(id === 'decrypt-file-passcode' ? 'input' : 'change', clearReceived);
  }
  $('btn-encrypt-file').onclick = async () => {
    clearSent();
    const file = input('encrypt-file').files?.[0];
    const passcode = input('file-key-passcode').value;
    if (!file) return status('Choose a file to encrypt.', true);
    if (!passcode.trim()) return status('Enter a passcode to protect the key image.', true);
    if (strength(passcode).level === 'weak' && !input('file-key-weak').checked) {
      return status('Choose a stronger passcode or explicitly accept the weak passcode risk.', true);
    }
    const current = generation;
    busy(true);
    status('Generating a random file key and protecting it with your passcode...');
    try {
      const encrypted = await encryptDetachedFile(file, file.name, passcode, progress('Encrypting', current));
      if (current !== generation) return;
      const canvas = rgbaToCanvas(encodeCodeArt(encrypted.keyPacket));
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'Passcode-protected file key image');
      const png = await canvasToBlob(canvas);
      if (current !== generation) return;
      setDownload('download-encrypted-file', encrypted.file, 'encrypted.vvfile');
      setDownload('download-key-image', png, 'file-key.png');
      $('file-key-preview').replaceChildren(canvas);
      const link = siteBase() + '#files';
      $<HTMLAnchorElement>('file-reveal-link').href = link;
      $('file-reveal-link').textContent = link;
      $<HTMLTextAreaElement>('file-share-message').value =
        `I sent you an encrypted file and a key image. Open ${link}, under "Decrypt a received file" choose the .vvfile attachment and the original key PNG, then enter the passcode I shared separately. Decrypt and save the file. You need both attachments; do not resize or convert the key image.`;
      $('file-send-result').hidden = false;
      input('file-key-passcode').value = '';
      updateStrength();
      status('File encrypted. Download and send both attachments with the website link; share the passcode separately.');
    } catch (e) {
      if (current !== generation) return;
      clearSent();
      status((e as Error).message, true);
    } finally {
      busy(false);
    }
  };
  $('btn-decrypt-file').onclick = async () => {
    clearReceived();
    const file = input('decrypt-file').files?.[0];
    const image = input('decrypt-key-image').files?.[0];
    const passcode = input('decrypt-file-passcode').value;
    if (!file || !image) return status('Choose both the encrypted file and its key image.', true);
    if (!passcode.trim()) return status('Enter the key image passcode.', true);
    const current = generation;
    busy(true);
    status('Reading and unlocking the key image locally...');
    try {
      const packet = decodeCodeArt(await blobToRgba(image, 4096));
      if (current !== generation) return;
      const decrypted = await decryptDetachedFile(file, packet, passcode, progress('Decrypting', current));
      if (current !== generation) return;
      setDownload('download-decrypted-file', decrypted.file, decrypted.name);
      $('download-decrypted-file').textContent = `Save ${decrypted.name}`;
      $('file-receive-result').hidden = false;
      input('decrypt-file-passcode').value = '';
      status('File decrypted and authenticated. Save it, then clear the result when finished.');
    } catch (e) {
      if (current !== generation) return;
      status((e as Error).message, true);
    } finally {
      busy(false);
    }
  };
  $('btn-copy-file-message').onclick = async () => {
    try {
      await navigator.clipboard.writeText($<HTMLTextAreaElement>('file-share-message').value);
      status('Instructions and website link copied. Attach both downloads; share the passcode separately.');
    } catch {
      status('Copying was blocked. Select and copy the displayed instructions instead.', true);
    }
  };
  const clearAll = () => {
    generation++;
    clearSent();
    clearReceived();
    for (const id of ['encrypt-file', 'file-key-passcode', 'decrypt-file', 'decrypt-key-image', 'decrypt-file-passcode']) input(id).value = '';
    updateStrength();
    status('Files, passcodes and download links cleared from this page.');
  };
  $('btn-clear-files').onclick = clearAll;
  window.addEventListener('pagehide', clearAll);
}
