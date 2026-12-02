import { decodeCodeArt, encodeCodeArt } from './codeart';
import { decryptDetachedFile, encryptDetachedFile } from './filecrypto';
import { blobToRgba, canvasToBlob, rgbaToCanvas } from './imageio';
import { decodeEncryptedFileBase64, encodeEncryptedFileBase64, initFilePaste } from './filetransfer';
import { listContacts, listFileKeys, listKeys, unprotectKey } from './keystore';
import { fingerprintWords, type Identity, type PublicKey } from './pubkey';
import { strength } from './strength';

type FileTab = 'encrypt' | 'decrypt';
const FILE_TABS: FileTab[] = ['encrypt', 'decrypt'];
let activeFileTab: FileTab = 'encrypt';

export function fileTabFromHash(hash: string): FileTab | null {
  if (hash === '#files/encrypt') return 'encrypt';
  if (hash === '#files/decrypt' || hash === '#files') return 'decrypt';
  return null;
}

export const fileTabHash = (tab: FileTab = activeFileTab) => `#files/${tab}`;

export function showFileTab(which: FileTab = activeFileTab): void {
  activeFileTab = which;
  for (const tab of FILE_TABS) {
    const selected = tab === which;
    const button = document.getElementById(`file-tab-${tab}`)!;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.getElementById(`file-panel-${tab}`)!.hidden = !selected;
  }
}

export function initFilesUi(siteBase: () => string, deps: {
  showKeys: () => void;
  inspectKeyImage: (file: File, passcode: string) => Promise<void>;
}): void {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const input = (id: string) => $<HTMLInputElement>(id);
  const select = (id: string) => $<HTMLSelectElement>(id);
  const selectTab = (tab: FileTab) => {
    showFileTab(tab);
    if (location.hash !== fileTabHash(tab)) location.hash = fileTabHash(tab);
  };
  for (const [index, tab] of FILE_TABS.entries()) {
    const button = $(`file-tab-${tab}`);
    button.onclick = () => selectTab(tab);
    button.onkeydown = (event) => {
      let next: FileTab;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') next = FILE_TABS[1 - index];
      else if (event.key === 'Home') next = 'encrypt';
      else if (event.key === 'End') next = 'decrypt';
      else return;
      event.preventDefault();
      selectTab(next);
      $(`file-tab-${next}`).focus();
    };
  }
  const status = (message: string, error = false) => {
    $('file-crypto-status').textContent = message;
    $('file-crypto-status').classList.toggle('error', error);
  };
  const urls = new Map<string, string>();
  let encryptedOutput: Blob | null = null;
  let generation = 0;
  const syncKeyMode = () => {
    const encryptSaved = !!select('file-encrypt-key').value;
    const decryptSaved = !!select('file-decrypt-key').value;
    $('file-image-passcode-row').hidden = encryptSaved;
    $('btn-encrypt-file').textContent = encryptSaved ? 'Encrypt with selected public key' : 'Generate key & encrypt file';
    $('file-received-image-row').hidden = decryptSaved;
    $('btn-import-file-key-image').hidden = decryptSaved;
    $('decrypt-file-passcode-label').textContent = decryptSaved ? "Saved key's local passphrase" : 'Key image passcode';
    const base64 = select('file-input-mode').value === 'base64';
    $('encrypted-file-input-row').hidden = base64;
    $('encrypted-base64-input-row').hidden = !base64;
  };
  const refresh = async () => {
    const [keys, contacts, fileKeys] = await Promise.all([listKeys(), listContacts(), listFileKeys()]);
    const update = (id: string, options: HTMLOptionElement[]) => {
      const selected = select(id).value;
      const label = select(id).selectedOptions[0]?.textContent ?? 'Saved key';
      if (selected && !options.some((o) => o.value === selected)) options.push(new Option(`${label} (unavailable)`, selected));
      select(id).replaceChildren(...options);
      select(id).value = selected;
    };
    const encryption = [new Option('Generate a one-file key and passcode-protected image', '')];
    const decryption = [new Option('Use a one-file key image', '')];
    for (const key of keys) {
      if (key.type === 'ed25519') continue;
      encryption.push(new Option(`${key.label} (your public key)`, `pair:${key.id}`));
      decryption.push(new Option(`${key.label} (private key)`, `pair:${key.id}`));
    }
    for (const contact of contacts) if (contact.type !== 'ed25519') encryption.push(new Option(`${contact.label} (contact's public key)`, `contact:${contact.id}`));
    for (const key of fileKeys) decryption.push(new Option(`${key.label} (one-file key)`, `file:${key.id}`));
    update('file-encrypt-key', encryption);
    update('file-decrypt-key', decryption);
    syncKeyMode();
    const selected = select('file-encrypt-key').value;
    const key = selected.startsWith('pair:') ? keys.find((k) => k.id === selected.slice(5)) : contacts.find((k) => k.id === selected.slice(8));
    const note = key ? `Fingerprint: ${await fingerprintWords({ type: key.type, raw: key.pub })}. Check these words with the owner. The recipient needs the matching private key; a public-key image cannot decrypt files.` : '';
    if (select('file-encrypt-key').value === selected) $('file-encrypt-key-info').textContent = note;
  };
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
    encryptedOutput = null;
    clearDownload('download-encrypted-file');
    clearDownload('download-key-image');
    clearDownload('download-file-base64');
    $('file-key-preview').replaceChildren();
    $<HTMLTextAreaElement>('file-share-message').value = '';
    $<HTMLTextAreaElement>('file-base64-output').value = '';
    $('file-base64-result').hidden = true;
    $('file-send-result').hidden = true;
    $('download-key-image').hidden = true;
  };
  const clearReceived = () => {
    clearDownload('download-decrypted-file');
    $('download-decrypted-file').textContent = 'Save decrypted file';
    $('file-receive-result').hidden = true;
  };
  const busy = (value: boolean) => {
    for (const control of $('panel-files').querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement>('input, select, button, textarea')) control.disabled = value;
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
  for (const [file, zone, button] of [
    ['encrypt-file', 'encrypt-file-paste', 'btn-paste-encrypt-file'],
    ['decrypt-file', 'decrypt-file-paste', 'btn-paste-decrypt-file'],
    ['decrypt-key-image', 'decrypt-key-paste', 'btn-paste-decrypt-key'],
  ]) initFilePaste(file, zone, button, status);
  select('file-input-mode').addEventListener('change', () => { clearReceived(); syncKeyMode(); });
  $('file-base64-input').addEventListener('input', clearReceived);
  select('file-encrypt-key').addEventListener('change', () => {
    clearSent();
    input('file-key-passcode').value = '';
    updateStrength();
    syncKeyMode();
    void refresh().catch((e) => status(e.message, true));
  });
  select('file-decrypt-key').addEventListener('change', () => {
    clearReceived();
    input('decrypt-file-passcode').value = '';
    syncKeyMode();
  });
  $('btn-file-manage-keys').onclick = () => deps.showKeys();
  $('btn-import-file-key-image').onclick = async () => {
    const image = input('decrypt-key-image').files?.[0];
    if (!image) return status('Choose the received key image first.', true);
    const passcode = input('decrypt-file-passcode').value;
    input('decrypt-file-passcode').value = '';
    await deps.inspectKeyImage(image, passcode);
  };
  document.addEventListener('veilvia-keys-changed', () => void refresh().catch((e) => status(e.message, true)));
  void refresh().catch((e) => status(e.message, true));
  for (const id of ['decrypt-file', 'decrypt-key-image', 'decrypt-file-passcode']) {
    input(id).addEventListener(id === 'decrypt-file-passcode' ? 'input' : 'change', clearReceived);
  }
  $('btn-encrypt-file').onclick = async () => {
    clearSent();
    const file = input('encrypt-file').files?.[0];
    const selected = select('file-encrypt-key').value;
    const passcode = selected ? '' : input('file-key-passcode').value;
    if (!file) return status('Choose a file to encrypt.', true);
    if (!selected && !passcode.trim()) return status('Enter a passcode to protect the key image.', true);
    if (!selected && strength(passcode).level === 'weak' && !input('file-key-weak').checked) {
      return status('Choose a stronger passcode or explicitly accept the weak passcode risk.', true);
    }
    const current = generation;
    busy(true);
    status(selected ? 'Locking a fresh file key to the selected public key...' : 'Generating a random file key and protecting it with your passcode...');
    try {
      let recipient: PublicKey | undefined;
      if (selected) {
        const key = selected.startsWith('pair:')
          ? (await listKeys()).find((k) => k.id === selected.slice(5))
          : (await listContacts()).find((k) => k.id === selected.slice(8));
        if (!key || key.type === 'ed25519') throw new Error('The selected encryption key is unavailable. Choose a saved encryption key again.');
        recipient = { type: key.type, raw: key.pub };
      }
      const encrypted = await encryptDetachedFile(file, file.name, passcode, progress('Encrypting', current), recipient);
      if (current !== generation) return;
      if (!selected) {
        const canvas = rgbaToCanvas(encodeCodeArt(encrypted.keyPacket));
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', 'Passcode-protected file key image');
        const png = await canvasToBlob(canvas);
        if (current !== generation) return;
        setDownload('download-key-image', png, 'file-key.png');
        $('download-key-image').hidden = false;
        $('file-key-preview').replaceChildren(canvas);
      }
      setDownload('download-encrypted-file', encrypted.file, 'encrypted.vvfile');
      encryptedOutput = encrypted.file;
      const link = siteBase() + fileTabHash('decrypt');
      $<HTMLAnchorElement>('file-reveal-link').href = link;
      $('file-reveal-link').textContent = link;
      $('file-send-instructions').textContent = selected ? 'Send the encrypted file and this link:' : 'Send both downloads and this link:';
      $('file-send-key-note').textContent = selected
        ? 'Only the matching private key can decrypt this file. The recipient must already have it, or explicitly import a private-key transfer image in Your keys. A public-key image grants encryption access only. This file is not signed.'
        : 'Keep both downloads: the random 256-bit file key is in the passcode-protected image, never in the link. Keep the original PNG unchanged. Losing the image or passcode means the file cannot be recovered. You can import the one-file key into Your keys. This file is not signed.';
      $<HTMLTextAreaElement>('file-share-message').value = selected
        ? `I sent you a file encrypted to your public key. Open ${link}, choose the .vvfile attachment and select your matching private key under Decryption key, then enter its local passphrase. If you have a private-key transfer image, explicitly import it in Your keys first. A public key alone cannot decrypt this file.`
        : `I sent you an encrypted file and a key image. Open ${link}, on "Decrypt file" choose the .vvfile attachment and the original key PNG, then enter the passcode I shared separately. Decrypt and save the file. You need both attachments; do not resize or convert the key image.`;
      $('file-send-result').hidden = false;
      input('file-key-passcode').value = '';
      updateStrength();
      status(selected ? 'File encrypted to the selected public key. Send the encrypted attachment and link; the recipient needs its matching private key.'
        : 'File encrypted. Download and send both attachments with the website link; share the passcode separately.');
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
    let file: Blob | undefined = input('decrypt-file').files?.[0];
    const base64 = select('file-input-mode').value === 'base64';
    const image = input('decrypt-key-image').files?.[0];
    const selected = select('file-decrypt-key').value;
    const passcode = input('decrypt-file-passcode').value;
    if ((!base64 && !file) || (!selected && !image)) return status('Choose the encrypted file and a saved key or its one-file key image.', true);
    if (base64 && !$<HTMLTextAreaElement>('file-base64-input').value.trim()) return status('Paste the complete Base64 encrypted file data.', true);
    if (!passcode.trim()) return status(selected ? "Enter the saved key's local passphrase." : 'Enter the key image passcode.', true);
    const current = generation;
    busy(true);
    status('Unlocking the decryption key locally...');
    try {
      if (base64) file = await decodeEncryptedFileBase64($<HTMLTextAreaElement>('file-base64-input').value);
      if (current !== generation) return;
      let packet: Uint8Array | null = null;
      const identities: Identity[] = [];
      if (selected.startsWith('pair:')) {
        const key = (await listKeys()).find((k) => k.id === selected.slice(5) && k.type !== 'ed25519');
        if (!key) throw new Error('That private key is no longer available.');
        const identity = await unprotectKey(key, passcode);
        if (!identity) throw new Error("The private key could not be unlocked. Check its local passphrase.");
        identities.push(identity);
      } else if (selected.startsWith('file:')) {
        const key = (await listFileKeys()).find((k) => k.id === selected.slice(5));
        if (!key) throw new Error('That one-file key is no longer available.');
        packet = key.packet;
      } else {
        packet = decodeCodeArt(await blobToRgba(image!, 4096));
      }
      if (current !== generation) return;
      const decrypted = await decryptDetachedFile(file!, packet, passcode, progress('Decrypting', current), identities);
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
  $('btn-file-base64').onclick = async () => {
    if (!encryptedOutput) return;
    const current = generation;
    busy(true);
    status('Encoding the encrypted file as Base64 locally...');
    try {
      const text = await encodeEncryptedFileBase64(encryptedOutput);
      if (current !== generation) return;
      $<HTMLTextAreaElement>('file-base64-output').value = text;
      setDownload('download-file-base64', new Blob([text], { type: 'text/plain' }), 'encrypted.vvfile.b64.txt');
      $('file-base64-result').hidden = false;
      status('Base64 ready. Send the entire text with the same key image or saved-key instructions.');
    } catch (e) {
      if (current === generation) status((e as Error).message, true);
    } finally { busy(false); }
  };
  $('btn-copy-file-base64').onclick = async () => {
    const field = $<HTMLTextAreaElement>('file-base64-output');
    try {
      await navigator.clipboard.writeText(field.value);
      status('Base64 encrypted file copied. Its key is still required for decryption.');
    } catch {
      field.select();
      status('Copying was blocked. Copy the selected Base64 text manually or download the text file.', true);
    }
  };
  $('btn-copy-file-message').onclick = async () => {
    try {
      await navigator.clipboard.writeText($<HTMLTextAreaElement>('file-share-message').value);
      status('Instructions and website link copied. Attach the download(s) described in the instructions.');
    } catch {
      status('Copying was blocked. Select and copy the displayed instructions instead.', true);
    }
  };
  const clearAll = () => {
    generation++;
    clearSent();
    clearReceived();
    for (const id of ['encrypt-file', 'file-key-passcode', 'decrypt-file', 'decrypt-key-image', 'decrypt-file-passcode']) input(id).value = '';
    $<HTMLTextAreaElement>('file-base64-input').value = '';
    updateStrength();
    status('Files, passcodes and download links cleared from this page.');
  };
  $('btn-clear-files').onclick = clearAll;
  window.addEventListener('pagehide', clearAll);
}
