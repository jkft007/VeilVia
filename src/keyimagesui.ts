import { blobToRgba, canvasToBlob, rgbaToCanvas } from './imageio';
import { initFilePaste } from './filetransfer';
import { createFileKeyImage, createKeyImage, openKeyImage, protectImportedFileKey, type OpenedKeyImage } from './keyimages';
import { deleteFileKey, listContacts, listFileKeys, listKeys, reprotectKey, saveContact, saveFileKey, saveKey } from './keystore';
import { fingerprintWords } from './pubkey';
import { strength } from './strength';
import { ImagePointSender, ImagePolicyEditor, ImageReceiver } from './imageaccessui';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);
let receiveImage: (file: File, passcode: string, opened?: OpenedKeyImage) => Promise<void>;
export const inspectReceivedKeyImage = (file: File, passcode: string, opened?: OpenedKeyImage) => receiveImage(file, passcode, opened);

export function initKeyImagesUi(deps: { refreshKeys: () => Promise<void>; showKeys: () => void }): void {
  let pending: { opened: OpenedKeyImage; passcode: string } | undefined;
  let exportUrl = '';
  let generation = 0;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  const status = (text: string, error = false) => {
    $('key-image-status').textContent = text;
    $('key-image-status').classList.toggle('error', error);
  };
  const clearExport = () => {
    if (exportUrl) URL.revokeObjectURL(exportUrl);
    exportUrl = '';
    $('key-image-download').removeAttribute('href');
    $('key-image-preview').replaceChildren();
    $('key-image-export-result').hidden = true;
  };
  const clearImport = () => {
    clearTimeout(pendingTimer);
    pending = undefined;
    $('key-image-import-preview').hidden = true;
    $('key-image-import-info').textContent = '';
    for (const id of ['key-image-import-label', 'key-image-local-pass', 'key-image-local-pass2']) input(id).value = '';
  };
  const busy = (value: boolean) => {
    for (const control of $('key-image-tools').querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) control.disabled = value;
    $('key-image-tools').setAttribute('aria-busy', String(value));
    pointSender.setBusy(value);
  };
  const pointSender = new ImagePointSender($('key-export-image-lock'), () => {
    clearExport();
    $('key-export-typed-code').hidden = pointSender.enabled;
  });
  const imagePolicy = new ImagePolicyEditor($('key-export-image-policy'), true, { loads: 2, lifetime: 300 });
  $('key-export-image-policy').addEventListener('change', clearExport);
  const imageAccess = new ImageReceiver($('key-import-image-access'), () => {
    clearImport();
    input('key-image-file').value = '';
    input('key-image-import-code').value = '';
    $('key-import-typed-code').hidden = false;
  }, status);
  input('key-image-file').addEventListener('change', async () => {
    const file = input('key-image-file').files?.[0];
    imageAccess.clear();
    if (!file) return;
    try {
      const rgba = await blobToRgba(file, 4096);
      if (input('key-image-file').files?.[0] !== file) return;
      await imageAccess.load([rgba]);
      $('key-import-typed-code').hidden = imageAccess.points;
    } catch (e) { status((e as Error).message, true); }
  });
  const syncExport = () => {
    const fileKey = select('key-image-export-key').value.startsWith('file:');
    const privateKey = !fileKey && select('key-image-kind').value === 'private';
    $('key-image-kind-row').hidden = fileKey;
    $('key-image-private-row').hidden = !privateKey;
    $('key-image-unlock-row').hidden = !(fileKey || privateKey);
    input('key-image-private-confirm').checked = false;
    input('key-image-key-pass').value = '';
  };
  const refresh = async () => {
    const [keys, fileKeys] = await Promise.all([listKeys(), listFileKeys()]);
    const chosen = select('key-image-export-key').value;
    const options = [new Option('Choose a key', '')];
    for (const key of keys) if (key.type !== 'ed25519') options.push(new Option(`${key.label} (key pair)`, `pair:${key.id}`));
    for (const key of fileKeys) options.push(new Option(`${key.label} (one-file key)`, `file:${key.id}`));
    select('key-image-export-key').replaceChildren(...options);
    select('key-image-export-key').value = options.some((o) => o.value === chosen) ? chosen : '';
    const list = $('my-file-keys');
    list.replaceChildren();
    for (const key of fileKeys) {
      const card = document.createElement('div');
      card.className = 'keycard';
      const title = document.createElement('b');
      title.textContent = key.label;
      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = `One-file decryption key (not a key pair). File ID: ${key.id}. Protected by its local passphrase.`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost small';
      remove.textContent = 'Delete one-file key';
      remove.onclick = async () => {
        if (!remove.dataset.armed) {
          remove.dataset.armed = '1';
          remove.textContent = 'Really delete?';
          setTimeout(() => { delete remove.dataset.armed; remove.textContent = 'Delete one-file key'; }, 4000);
          return;
        }
        try {
          await deleteFileKey(key.id);
          await deps.refreshKeys();
          status('One-file key deleted from this device. Keep its original image if you need to recover it.');
        } catch (e) { status((e as Error).message, true); }
      };
      card.append(title, note, remove);
      list.append(card);
    }
    syncExport();
  };
  document.addEventListener('veilvia-keys-changed', () => void refresh().catch((e) => status(e.message, true)));
  void refresh().catch((e) => status(e.message, true));

  for (const id of ['key-image-export-key', 'key-image-kind']) {
    select(id).addEventListener('change', () => { clearExport(); syncExport(); });
  }
  for (const id of ['key-image-code', 'key-image-key-pass', 'key-image-private-confirm']) input(id).addEventListener('input', clearExport);
  input('key-image-code').addEventListener('input', () => {
    $('key-image-weak-row').hidden = strength(input('key-image-code').value).level !== 'weak';
    input('key-image-weak').checked = false;
  });
  input('key-image-local-pass').addEventListener('input', () => {
    $('key-image-local-weak-row').hidden = strength(input('key-image-local-pass').value).level !== 'weak';
    input('key-image-local-weak').checked = false;
  });
  input('key-image-file').addEventListener('change', clearImport);
  initFilePaste('key-image-file', 'key-image-paste', 'btn-paste-key-image', status);
  input('key-image-import-code').addEventListener('input', clearImport);
  $('key-image-create').onclick = async () => {
    clearExport();
    const chosen = select('key-image-export-key').value;
    let passcode = input('key-image-code').value;
    let pointLock: Awaited<ReturnType<ImagePointSender['prepare']>> | undefined;
    const keyPassphrase = input('key-image-key-pass').value;
    const kind = select('key-image-kind').value === 'private' ? 'private' : 'public';
    if (!chosen) return status('Choose a saved encryption key first.', true);
    if (pointSender.enabled) {
      try { pointLock = await pointSender.prepare(); passcode = pointLock.passcode; }
      catch (e) { return status((e as Error).message, true); }
    }
    if (!passcode.trim()) return status('Enter a passcode for the image.', true);
    if (!pointLock && strength(passcode).level === 'weak' && !input('key-image-weak').checked) return status('Use a stronger image passcode or explicitly accept the risk.', true);
    if (chosen.startsWith('pair:') && kind === 'private' && !input('key-image-private-confirm').checked) return status('Explicitly confirm that you intend to transfer private-key decryption access.', true);
    const current = generation;
    busy(true);
    status('Protecting the key image locally...');
    try {
      let packet: Uint8Array;
      const policy = imagePolicy.read();
      if (chosen.startsWith('pair:')) {
        const key = (await listKeys()).find((k) => k.id === chosen.slice(5) && k.type !== 'ed25519');
        if (!key) throw new Error('That key is no longer available.');
        packet = await createKeyImage(key, kind, passcode, keyPassphrase, policy);
      } else {
        const key = (await listFileKeys()).find((k) => k.id === chosen.slice(5));
        if (!key) throw new Error('That file key is no longer available.');
        packet = await createFileKeyImage(key, keyPassphrase, passcode, policy);
      }
      if (current !== generation) return;
      const canvas = rgbaToCanvas({ ...(pointLock ? pointLock.wrap(packet) : await pointSender.render(packet, passcode)), policy });
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', pointLock ? 'Image-point-locked key image' : 'Passcode-protected key image');
      const png = await canvasToBlob(canvas);
      if (current !== generation) return;
      exportUrl = URL.createObjectURL(png);
      $<HTMLAnchorElement>('key-image-download').href = exportUrl;
      $('key-image-preview').replaceChildren(canvas);
      $('key-image-export-result').hidden = false;
      $('key-image-share-note').textContent = `Send the original PNG attachment and website link. Share the ${pointLock ? 'point order' : 'passcode'} separately. Maximum ${policy.loads} loads per browser-tab session.${policy.expires ? ` Expires ${new Date(policy.expires * 1000).toLocaleString()}.` : ''} The recipient can explicitly import it below. Image access limits cannot revoke keys already imported.`;
      input('key-image-code').value = '';
      input('key-image-key-pass').value = '';
      input('key-image-private-confirm').checked = false;
      $('key-image-weak-row').hidden = true;
      status(`Key image ready. Send its original PNG and website link; share the ${pointLock ? 'point order' : 'image passcode'} separately.`);
    } catch (e) {
      if (current === generation) status((e as Error).message, true);
    } finally { busy(false); }
  };

  receiveImage = async (file, passcode, inspected) => {
    deps.showKeys();
    $<HTMLDetailsElement>('key-image-import').open = true;
    clearImport();
    const current = generation;
    busy(true);
    status('Reading the protected key image...');
    try {
      let opened = inspected;
      if (!opened) {
        passcode = imageAccess.passcode(passcode);
        if (!passcode.trim()) throw new Error('Enter the image passcode.');
        opened = await imageAccess.run(async () => openKeyImage(await imageAccess.readPacket(passcode), passcode));
      }
      const description = opened.kind === 'file'
        ? `One-file decryption key. File ID: ${opened.id}. It can only decrypt its original file.${opened.publicKey ? ` Included public key fingerprint: ${await fingerprintWords(opened.publicKey)}. The secret file key, not the public key, grants decryption. This is not proof of the sender's identity.` : ''}`
        : `${opened.kind === 'public' ? 'Public key only: can encrypt files, cannot decrypt them.' : 'Private key pair: can decrypt files encrypted for this key.'} Fingerprint: ${await fingerprintWords(opened.kind === 'public' ? opened.publicKey : { type: opened.key.type, raw: opened.key.pub })}`;
      if (current !== generation) return;
      pending = { opened, passcode };
      if (opened.expires) {
        const deadline = opened.expires;
        const expire = () => {
          if (!pending || pending.opened !== opened) return;
          if (Date.now() < deadline * 1000) pendingTimer = setTimeout(expire, Math.min(deadline * 1000 - Date.now(), 2147483647));
          else { clearImport(); status('The key image expired. Read a currently available image before importing.', true); }
        };
        expire();
        if (!pending) return;
      }
      $('key-image-import-info').textContent = description;
      input('key-image-import-label').value = opened.label;
      $('key-image-local-row').hidden = opened.kind === 'public';
      $('key-image-local-weak-row').hidden = true;
      input('key-image-local-weak').checked = false;
      $('key-image-import-preview').hidden = false;
      input('key-image-import-code').value = '';
      status('Key read, not saved. Check its details, then choose Import into Your keys.');
    } catch (e) {
      if (current === generation) status((e as Error).message, true);
    } finally { busy(false); }
  };
  $('key-image-read').onclick = async () => {
    const file = input('key-image-file').files?.[0];
    if (!file) return status('Choose a key image first.', true);
    await receiveImage(file, input('key-image-import-code').value);
  };
  $('key-image-save').onclick = async () => {
    if (!pending) return status('Read a key image first.', true);
    const { opened, passcode } = pending;
    if (opened.expires && Date.now() >= opened.expires * 1000) { clearImport(); return status('The key image has expired.', true); }
    const label = input('key-image-import-label').value.trim().slice(0, 60) || opened.label;
    const localPass = input('key-image-local-pass').value;
    if (opened.kind !== 'public') {
      if (!localPass.trim()) return status('Choose a local passphrase to protect this key.', true);
      if (localPass !== input('key-image-local-pass2').value) return status('The local passphrases do not match.', true);
      if (strength(localPass).level === 'weak' && !input('key-image-local-weak').checked) return status('Use a stronger local passphrase or explicitly accept the risk.', true);
    }
    const current = generation;
    busy(true);
    status('Importing and protecting the key on this device...');
    try {
      let duplicate = false;
      if (opened.kind === 'public') {
        const [keys, contacts] = await Promise.all([listKeys(), listContacts()]);
        duplicate = keys.some((k) => k.id === opened.id) || contacts.some((c) => c.id === opened.id);
        if (!duplicate && current === generation) await saveContact({ id: opened.id, label, type: opened.publicKey.type, pub: opened.publicKey.raw, added: Date.now() });
      } else if (opened.kind === 'private') {
        duplicate = (await listKeys()).some((k) => k.id === opened.id);
        if (!duplicate) {
          const key = await reprotectKey(opened.key, passcode, localPass);
          if (current !== generation) return;
          await saveKey({ ...key, label });
        }
      } else {
        duplicate = (await listFileKeys()).some((k) => k.id === opened.id);
        if (!duplicate) {
          const key = await protectImportedFileKey(opened.record, label, localPass);
          if (current !== generation) return;
          await saveFileKey(key);
        }
      }
      if (current !== generation) return;
      clearImport();
      input('key-image-file').value = '';
      await deps.refreshKeys();
      await refresh();
      status(duplicate ? 'This key is already saved. Its existing name and protection were not changed.'
        : opened.kind === 'public' ? 'Public key imported under Contacts. Select it to encrypt files; it cannot decrypt files.'
          : 'Key imported into Your keys. Select it under Decryption key in Files > Decrypt file and enter its new local passphrase.');
    } catch (e) {
      if (current === generation) status((e as Error).message, true);
    } finally { busy(false); }
  };
  const clear = () => {
    generation++;
    imageAccess.clear();
    pointSender.clear();
    $('key-export-typed-code').hidden = false;
    $('key-import-typed-code').hidden = false;
    clearExport();
    clearImport();
    for (const control of $('key-image-tools').querySelectorAll<HTMLInputElement>('input')) {
      if (control.type === 'checkbox') control.checked = false;
      else control.value = '';
    }
    $('key-image-weak-row').hidden = true;
    $('key-image-local-weak-row').hidden = true;
    status('Key-image previews and passcodes cleared. Saved keys have not been deleted.');
  };
  $('key-images-clear').onclick = clear;
  window.addEventListener('pagehide', clear);
}
