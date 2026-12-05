import { decryptDetachedFile, encryptDetachedFile } from './filecrypto';
import { blobToRgba, canvasToBlob, rgbaToCanvas } from './imageio';
import { decodeEncryptedFileBase64, encodeEncryptedFileBase64, initFilePaste } from './filetransfer';
import { fileShareMessage } from './fileshare';
import { listContacts, listFileKeys, listKeys, unprotectKey } from './keystore';
import { fingerprintWords, type Identity, type PublicKey } from './pubkey';
import { strength } from './strength';
import { ImagePointSender, ImagePolicyEditor, ImageReceiver } from './imageaccessui';
import { openKeyImage, type OpenedKeyImage } from './keyimages';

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
  inspectKeyImage: (file: File, passcode: string, opened?: OpenedKeyImage) => Promise<void>;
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
    const hasImage = !encryptSaved || input('file-access-image').checked;
    const decryptSaved = !!select('file-decrypt-key').value;
    $('file-access-image-row').hidden = !encryptSaved;
    $('file-image-passcode-row').hidden = !hasImage;
    $('file-typed-code').hidden = filePointSender.enabled;
    $('btn-encrypt-file').textContent = encryptSaved ? hasImage ? 'Encrypt & create access image' : 'Encrypt with selected public key' : 'Generate key & encrypt file';
    $('file-received-image-row').hidden = decryptSaved;
    $('btn-import-file-key-image').hidden = decryptSaved;
    $('file-image-access').hidden = decryptSaved || !fileImageAccess.loaded;
    $('file-decrypt-typed-code').hidden = !decryptSaved && fileImageAccess.points;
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
    const decryption = [new Option('Use a file key/access image', '')];
    for (const key of keys) {
      if (key.type === 'ed25519') continue;
      encryption.push(new Option(`${key.label} (your key pair)`, `pair:${key.id}`));
      decryption.push(new Option(`${key.label} (private key)`, `pair:${key.id}`));
    }
    for (const contact of contacts) if (contact.type !== 'ed25519') encryption.push(new Option(`${contact.label} (contact's public key)`, `contact:${contact.id}`));
    for (const key of fileKeys) decryption.push(new Option(`${key.label} (one-file key)`, `file:${key.id}`));
    update('file-encrypt-key', encryption);
    update('file-decrypt-key', decryption);
    syncKeyMode();
    const selected = select('file-encrypt-key').value;
    const key = selected.startsWith('pair:') ? keys.find((k) => k.id === selected.slice(5)) : contacts.find((k) => k.id === selected.slice(8));
    const note = key ? `Fingerprint: ${await fingerprintWords({ type: key.type, raw: key.pub })}. ${selected.startsWith('pair:') ? 'For sharing, keep the file access image enabled below: it includes your public key and the secret key for this one file, never your private key.' : 'Check these words with the recipient. They can use the matching private key, or you can create a file access image below.'} The file is encrypted with a fresh AES key; the selected public key protects a recovery copy. A public key alone cannot decrypt it.` : '';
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
    $('file-key-expiry-note').textContent = '';
    $('file-key-expiry-note').hidden = true;
    $('file-base64-result').hidden = true;
    $('file-send-result').hidden = true;
    $('download-key-image').hidden = true;
  };
  const clearReceived = () => {
    clearDownload('download-decrypted-file');
    $('download-decrypted-file').textContent = 'Save decrypted file';
    $('file-receive-result').hidden = true;
    $<HTMLTextAreaElement>('file-received-message').value = '';
    $('file-received-message-row').hidden = true;
  };
  const filePointSender = new ImagePointSender($('file-image-lock'), () => { clearSent(); syncKeyMode(); });
  const fileImagePolicy = new ImagePolicyEditor($('file-image-policy'), true, { loads: 2, lifetime: 300 });
  $('file-image-policy').addEventListener('change', clearSent);
  const fileImageAccess = new ImageReceiver($('file-image-access'), () => {
    input('decrypt-key-image').value = '';
    input('decrypt-file-passcode').value = '';
    clearReceived();
    syncKeyMode();
  }, status);
  input('decrypt-key-image').addEventListener('change', async () => {
    const file = input('decrypt-key-image').files?.[0];
    fileImageAccess.clear();
    if (!file) return syncKeyMode();
    try {
      const rgba = await blobToRgba(file, 4096);
      if (input('decrypt-key-image').files?.[0] !== file) return;
      await fileImageAccess.load([rgba]);
      syncKeyMode();
    } catch (e) { status((e as Error).message, true); }
  });
  const busy = (value: boolean) => {
    for (const control of $('panel-files').querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLTextAreaElement>('input, select, button, textarea')) control.disabled = value;
    $('panel-files').setAttribute('aria-busy', String(value));
    filePointSender.setBusy(value);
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
  $('file-message').addEventListener('input', clearSent);
  for (const [file, zone, button] of [
    ['encrypt-file', 'encrypt-file-paste', 'btn-paste-encrypt-file'],
    ['decrypt-file', 'decrypt-file-paste', 'btn-paste-decrypt-file'],
    ['decrypt-key-image', 'decrypt-key-paste', 'btn-paste-decrypt-key'],
  ]) initFilePaste(file, zone, button, status);
  select('file-input-mode').addEventListener('change', () => { clearReceived(); syncKeyMode(); });
  $('file-base64-input').addEventListener('input', clearReceived);
  select('file-encrypt-key').addEventListener('change', () => {
    clearSent();
    input('file-access-image').checked = select('file-encrypt-key').value.startsWith('pair:');
    input('file-key-passcode').value = '';
    updateStrength();
    syncKeyMode();
    void refresh().catch((e) => status(e.message, true));
  });
  input('file-access-image').addEventListener('change', () => {
    clearSent();
    input('file-key-passcode').value = '';
    updateStrength();
    syncKeyMode();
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
    try {
      const passcode = fileImageAccess.passcode(input('decrypt-file-passcode').value);
      if (!passcode.trim()) throw new Error('Enter the key image passcode.');
      const opened = await fileImageAccess.run(async () => openKeyImage(await fileImageAccess.readPacket(passcode), passcode));
      if (input('decrypt-key-image').files?.[0] !== image) return;
      input('decrypt-file-passcode').value = '';
      await deps.inspectKeyImage(image, passcode, opened);
    } catch (e) { status((e as Error).message, true); }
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
    const hasImage = !selected || input('file-access-image').checked;
    let passcode = hasImage ? input('file-key-passcode').value : '';
    let pointLock: Awaited<ReturnType<ImagePointSender['prepare']>> | undefined;
    if (!file) return status('Choose a file to encrypt.', true);
    if (hasImage && filePointSender.enabled) {
      try { pointLock = await filePointSender.prepare(); passcode = pointLock.passcode; }
      catch (e) { return status((e as Error).message, true); }
    }
    if (hasImage && !passcode.trim()) return status('Enter a passcode to protect the key image.', true);
    if (hasImage && !pointLock && strength(passcode).level === 'weak' && !input('file-key-weak').checked) {
      return status('Choose a stronger passcode or explicitly accept the weak passcode risk.', true);
    }
    const current = generation;
    busy(true);
    status(hasImage ? 'Encrypting the file and creating its protected access image...' : 'Locking a fresh file key to the selected public key...');
    try {
      let recipient: PublicKey | undefined;
      let shareKey: { label: string; own: boolean } | undefined;
      if (selected) {
        const key = selected.startsWith('pair:')
          ? (await listKeys()).find((k) => k.id === selected.slice(5))
          : (await listContacts()).find((k) => k.id === selected.slice(8));
        if (!key || key.type === 'ed25519') throw new Error('The selected encryption key is unavailable. Choose a saved encryption key again.');
        recipient = { type: key.type, raw: key.pub };
        shareKey = { label: key.label, own: selected.startsWith('pair:') };
      }
      const policy = fileImagePolicy.read();
      const encrypted = await encryptDetachedFile(file, file.name, selected ? '' : passcode, progress('Encrypting', current), recipient, selected && hasImage ? passcode : undefined, policy, $<HTMLTextAreaElement>('file-message').value);
      if (current !== generation) return;
      if (hasImage) {
        const packet = selected ? encrypted.accessPacket! : encrypted.keyPacket;
        const canvas = rgbaToCanvas({ ...(pointLock ? pointLock.wrap(packet) : await filePointSender.render(packet, passcode)), policy });
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', pointLock ? 'Image-point-locked file access image' : 'Passcode-protected file access image');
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
      $('file-send-instructions').textContent = hasImage ? 'Send both downloads and this link:' : 'Send the encrypted file and this link:';
      $('file-send-key-note').textContent = hasImage
        ? `The image contains this file's random 256-bit decryption key${selected ? ' and the selected public key, but never your private key' : ''}. Anyone with the image and ${pointLock ? 'correct point order' : 'passcode'} can open this file only. Keep the original PNG unchanged and share the ${pointLock ? 'point order' : 'passcode'} separately. You can import the one-file key into Your keys.${selected ? ' The matching saved private key can still decrypt without the image.' : ` Losing the image or ${pointLock ? 'point order' : 'passcode'} means the file cannot be recovered.`} Image limits do not revoke keys already imported or erase downloaded files. This file is not signed.`
        : 'Only the matching private key can decrypt this file. Selecting your own key does not give the recipient that private key. To share access to just this file without transferring your private key, enable the file access image option and encrypt again. A public-key image grants encryption access only. This file is not signed.';
      $('file-key-expiry-note').hidden = !hasImage;
      $('file-key-expiry-note').textContent = !hasImage ? '' : policy.expires
        ? `Key image expires ${new Date(policy.expires * 1000).toLocaleString()}. Expiry is measured from creation, not the recipient's first opening. This is not a file-reading timer.`
        : 'Key image has no time expiry. This does not add a reading timer to the decrypted file or its message.';
      $<HTMLTextAreaElement>('file-share-message').value = fileShareMessage(link, !!hasImage, shareKey, pointLock ? 'points' : 'passcode', policy);
      $('file-send-result').hidden = false;
      input('file-key-passcode').value = '';
      updateStrength();
      status(hasImage ? `File encrypted. Download and send both attachments with the website link; share the ${pointLock ? 'point order' : 'image passcode'} separately.`
        : 'File encrypted to the selected public key. Send the encrypted attachment and link; the recipient needs its matching private key.');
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
    let passcode = input('decrypt-file-passcode').value;
    if ((!base64 && !file) || (!selected && !image)) return status('Choose the encrypted file and a saved key or its file key/access image.', true);
    if (base64 && !$<HTMLTextAreaElement>('file-base64-input').value.trim()) return status('Paste the complete Base64 encrypted file data.', true);
    if (!selected) {
      try { passcode = fileImageAccess.passcode(passcode); }
      catch (e) { return status((e as Error).message, true); }
    }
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
      }
      if (current !== generation) return;
      const decrypt = async () => {
        if (!selected) packet = await fileImageAccess.readPacket(passcode);
        return decryptDetachedFile(file!, packet, passcode, progress('Decrypting', current), identities);
      };
      const decrypted = await (selected ? decrypt() : fileImageAccess.run(decrypt));
      if (current !== generation) return;
      setDownload('download-decrypted-file', decrypted.file, decrypted.name);
      $('download-decrypted-file').textContent = `Save ${decrypted.name}`;
      $<HTMLTextAreaElement>('file-received-message').value = decrypted.message ?? '';
      $('file-received-message-row').hidden = !decrypted.message;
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
    fileImageAccess.clear();
    filePointSender.clear();
    clearSent();
    clearReceived();
    for (const id of ['encrypt-file', 'file-key-passcode', 'decrypt-file', 'decrypt-key-image', 'decrypt-file-passcode']) input(id).value = '';
    input('file-access-image').checked = select('file-encrypt-key').value.startsWith('pair:');
    $<HTMLTextAreaElement>('file-base64-input').value = '';
    $<HTMLTextAreaElement>('file-message').value = '';
    updateStrength();
    syncKeyMode();
    status('Files, messages, passcodes and download links cleared from this page.');
  };
  $('btn-clear-files').onclick = clearAll;
  window.addEventListener('pagehide', clearAll);
}
