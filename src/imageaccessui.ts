import { decodeCodeArt, decodeMicrodot, encodeCodeArt, type Rgba } from './codeart';
import { ExpiredError, WrongPassphraseError } from './crypto';
import { blobToRgba, generateCover, rgbaToCanvas } from './imageio';
import { DEFAULT_IMAGE_POLICY, ImageBudget, ImageLockedError, type ImagePolicy } from './imagepolicy';
import { parsePacket } from './packet';
import { PointPicker } from './pointpicker';
import { prepareTolerantPointLock, prepareRegionPointLock, pointPasscode, readPointImage, verifyPointPicture, type PointEnvelope } from './pointlock';
import { poofCanvas } from './poof';
import { decodePlainQr } from './qrmodes';
import { defaultStore, fingerprint, memoryStore } from './throttle';
import { findPhoto, hidePhoto } from './photo';
import { initFileDrop } from './filetransfer';
import { choosePointPhoto, loadPointPhoto, PICTURE_THEMES } from './pointpictures';

let budget: ImageBudget;
function imageBudget() {
  if (!budget) {
    let session;
    try { session = window.sessionStorage; session.setItem('veilvia-probe', '1'); session.removeItem('veilvia-probe'); }
    catch { session = memoryStore(); }
    budget = new ImageBudget(defaultStore(), session);
  }
  return budget;
}

export class ImagePolicyEditor {
  constructor(private host: HTMLElement, private expiry = true, defaults = { loads: 5, lifetime: 0 }) {
    host.innerHTML = `${expiry ? '<label>Key image expires <select data-expiry><option value="0">Never</option><option value="300">In 5 minutes</option><option value="600">In 10 minutes</option><option value="3600">In 1 hour</option><option value="86400">In 24 hours</option><option value="604800">In 7 days</option></select></label><p class="hint">Expiry starts when this key image is created, not when it is first opened. This is not a reading timer. The Hide tab\'s message expiry and reading-time settings do not apply here. Expiry cannot erase downloaded files or keys already imported.</p>' : ''}
      <details class="more"><summary>Advanced image access limits</summary>
      <label>Failed attempts per image <select data-attempts><option>1</option><option selected>3</option><option>5</option><option>10</option></select></label>
      <label>Loads per browser-tab session <select data-loads><option>1</option><option>2</option><option>3</option><option selected>5</option><option>10</option><option>20</option></select></label>
      <p class="hint">These are local app rules, not protection against offline brute force. Failed guesses persist on this device; load counts last for this browser-tab session. Removing and adding an image does not reset them. Clearing storage, using another session or altering the app or clock can bypass them. Destroying a loaded image never erases downloaded copies or revokes keys already imported. Custom limits and expiry are visible in the original PNG's metadata and can identify it as a VeilVia image. Use strong credentials.</p></details>`;
    host.querySelector<HTMLSelectElement>('[data-loads]')!.value = String(defaults.loads);
    if (expiry) host.querySelector<HTMLSelectElement>('[data-expiry]')!.value = String(defaults.lifetime);
  }
  read(expires?: number): ImagePolicy {
    const value = (selector: string) => Number(this.host.querySelector<HTMLSelectElement>(selector)!.value);
    const ttl = this.expiry ? value('[data-expiry]') : 0;
    return { attempts: value('[data-attempts]'), loads: value('[data-loads]'), expires: expires ?? (ttl ? Math.floor(Date.now() / 1000) + ttl : 0) };
  }
}

export class ImagePointSender {
  private method: HTMLSelectElement;
  private carrier: HTMLSelectElement;
  private editor: HTMLElement;
  private preview: HTMLElement;
  private pickerHost: HTMLElement;
  private picker: PointPicker;
  private cover: Rgba | null = null;
  private accepted: HTMLInputElement;
  private file: HTMLInputElement;
  private library: HTMLSelectElement;
  private lastPhoto?: string;
  private notice: HTMLElement;
  private token = 0;
  constructor(private host: HTMLElement, private changed: () => void, private force = false) {
    host.innerHTML = `<label>Image lock <select data-method><option value="typed">Typed passcode</option><option value="points">Ordered image points</option></select></label>
      <label data-carrier-row>Key image style <select data-carrier><option value="codeart">Generated code art</option><option value="picture">Choose or generate a picture</option></select></label>
      <div data-editor hidden>
        <div data-cover-drop><label>Picture to hold the secret/key <input data-cover type="file" accept="image/*,.heic,.heif" /></label></div>
        <label>Picture theme <select data-picture-library><option value="landmarks">Colourful landmarks (original)</option></select></label>
        <button data-generate type="button" class="ghost small">Generate a new picture</button>
        <p class="hint">Generate picks a realistic photograph from your chosen theme, not an animation frame or a new AI-generated image. Photos are bundled with this site; no external image service is contacted. Changing the picture clears your points. You can still select, paste or drop your own picture.</p>
        <p class="hint">Send the original PNG unchanged, without resizing, cropping or JPEG conversion.</p>
        <div data-preview class="image-cover-preview"></div>
        <p data-points class="hint">Choose Photo landmarks for point tolerance (about 3% in each direction), or Keypad buttons to find button edges automatically. Review the suggested outlines and choose Confirm buttons & enter sequence; use Correct outlines if any buttons are missed or incorrectly detected. In keypad mode, anywhere inside the same outlined button counts as the same key. Check that every button, including unused keys, is outlined. The complete public layout travels with the image, never your chosen sequence. Select 6 to 16 steps in order; repeats are allowed. The receiver uses the image's rules automatically. Zoom and Fit image only change the view. Share the sequence separately; never send an annotated screenshot.</p>
        <div data-picker></div>
        <label data-points class="check"><input data-risk type="checkbox" /> I understand memorable picture points and keypad sequences can be guessed, observed or tried offline. Keypad layouts and tolerance hints are public and can assist guessing; all keypad buttons, not just the chosen ones, must be defined. Local retry and expiry rules cannot protect copied images.</label>
        <p data-notice class="hint" role="status"></p>
      </div>`;
    this.method = host.querySelector('[data-method]')!;
    this.carrier = host.querySelector('[data-carrier]')!;
    this.editor = host.querySelector('[data-editor]')!;
    this.preview = host.querySelector('[data-preview]')!;
    this.pickerHost = host.querySelector('[data-picker]')!;
    this.accepted = host.querySelector('[data-risk]')!;
    this.file = host.querySelector('[data-cover]')!;
    this.library = host.querySelector('[data-picture-library]')!;
    for (const theme of PICTURE_THEMES) this.library.append(new Option(theme.label, `theme:${theme.key}`));
    this.library.onchange = () => { void this.generate(); };
    initFileDrop(this.file, host.querySelector('[data-cover-drop]')!);
    this.notice = host.querySelector('[data-notice]')!;
    this.picker = new PointPicker(this.pickerHost, () => this.changed());
    if (force) { this.method.value = 'points'; this.method.parentElement!.hidden = true; }
    const sync = () => {
      this.syncEditor();
      this.changed();
    };
    this.method.onchange = sync;
    this.carrier.onchange = sync;
    host.querySelector<HTMLButtonElement>('[data-generate]')!.onclick = () => { void this.generate(); };
    this.file.onchange = () => { const file = this.file.files?.[0]; if (file) void this.load(file); };
    host.addEventListener('paste', (event) => {
      if (this.editor.hidden) return;
      const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (!file) return;
      event.preventDefault(); event.stopPropagation();
      void this.load(file);
    });
    this.syncEditor();
  }
  get enabled(): boolean { return this.force || this.method.value === 'points'; }
  private syncEditor(): void {
    this.host.querySelector<HTMLElement>('[data-carrier-row]')!.hidden = this.enabled;
    this.editor.hidden = !this.enabled && this.carrier.value !== 'picture';
    this.preview.hidden = this.enabled;
    this.pickerHost.hidden = !this.enabled;
    for (const element of this.host.querySelectorAll<HTMLElement>('[data-points]')) element.hidden = !this.enabled;
    if (!this.editor.hidden) {
      if (!this.cover) void this.generate();
      else this.showCover();
    }
  }
  private showCover(): void {
    if (!this.cover) return;
    this.preview.replaceChildren(...(this.enabled ? [] : [rgbaToCanvas(this.cover)]));
    if (this.enabled) this.picker.setImage(this.cover);
    else this.picker.clear();
  }
  private setImage(image: Rgba): void {
    this.cover = image;
    this.accepted.checked = false;
    this.showCover();
    this.changed();
  }
  private async generate(): Promise<void> {
    const token = ++this.token;
    this.cover = null;
    this.picker.clear();
    this.preview.replaceChildren();
    this.accepted.checked = false;
    this.file.value = '';
    this.notice.textContent = 'Generating picture locally...';
    this.changed();
    try {
      if (this.library.value !== 'landmarks') {
        const photo = choosePointPhoto(this.library.value, this.lastPhoto);
        const image = await loadPointPhoto(photo);
        if (token !== this.token) return;
        this.lastPhoto = photo.file;
        this.setImage(image);
        this.notice.textContent = `${photo.label}. ${this.enabled ? 'Choose your points before encrypting.' : 'Protect this picture with the image passcode below.'} The exact photo travels in the exported PNG; the recipient does not regenerate it.`;
        return;
      }
      const canvas = rgbaToCanvas(generateCover(1024, 768));
      const ctx = canvas.getContext('2d')!;
      for (let i = 0; i < 35; i++) {
        const x = 35 + Math.random() * 954;
        const y = 35 + Math.random() * 698;
        const size = 10 + Math.random() * 35;
        ctx.fillStyle = `hsl(${Math.random() * 360} 75% 65%)`;
        ctx.beginPath();
        if (i % 3) ctx.arc(x, y, size, 0, Math.PI * 2);
        else { ctx.moveTo(x, y - size); ctx.lineTo(x + size, y + size); ctx.lineTo(x - size, y + size); }
        ctx.fill();
      }
      const context = canvas.getContext('2d')!;
      this.setImage({ width: canvas.width, height: canvas.height, data: context.getImageData(0, 0, canvas.width, canvas.height).data });
      this.notice.textContent = `New picture generated locally. ${this.enabled ? 'Choose your points before encrypting.' : 'Protect it with the image passcode below.'}`;
    } catch (e) {
      if (token === this.token) this.notice.textContent = (e as Error).message || 'Could not generate picture. Choose another theme or your own picture.';
    }
  }
  private async load(file: File): Promise<void> {
    const token = ++this.token;
    this.cover = null;
    this.picker.clear();
    this.preview.replaceChildren();
    this.notice.textContent = 'Loading picture...';
    this.changed();
    try {
      const image = await blobToRgba(file, 2400);
      if (token !== this.token) return;
      if (image.width < 64 || image.height < 64) throw new Error('Choose a picture at least 64 pixels wide and high.');
      this.setImage(image);
      this.notice.textContent = 'Picture loaded. The exported PNG keeps this view; send it unchanged.';
    } catch (e) { if (token === this.token) { this.cover = null; this.picker.clear(); this.notice.textContent = (e as Error).message; } }
  }
  async prepare() {
    if (!this.cover) throw new Error('Choose or generate a picture first.');
    if (!this.accepted.checked) throw new Error('Accept the image-point guessing risk before encrypting.');
    if (this.picker.editingRegions) throw new Error('Check every keypad button and choose Confirm buttons & enter sequence, then select your passcode.');
    const regions = this.picker.regions;
    return regions ? prepareRegionPointLock(this.cover, regions, this.picker.positions) : prepareTolerantPointLock(this.cover, this.picker.positions);
  }
  async render(packet: Uint8Array, passcode: string): Promise<Rgba> {
    if (this.carrier.value !== 'picture') return encodeCodeArt(packet);
    if (!this.cover) throw new Error('Choose or generate a picture first.');
    return hidePhoto('lsb', this.cover, [{ pass: passcode, packet }]);
  }
  setBusy(value: boolean): void {
    this.host.setAttribute('aria-busy', String(value));
    this.picker.setBusy(value);
    for (const control of this.host.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input,select,button')) control.disabled = value;
  }
  clear(): void {
    this.token++;
    this.cover = null;
    this.picker.clear();
    this.preview.replaceChildren();
    this.file.value = '';
    this.accepted.checked = false;
    this.method.value = this.force ? 'points' : 'typed';
    this.carrier.value = 'codeart';
    this.library.value = 'landmarks';
    this.lastPhoto = undefined;
    this.notice.textContent = '';
    this.syncEditor();
  }
}

export class ImageReceiver {
  private picker: PointPicker;
  private pickerHost = document.createElement('div');
  private note = document.createElement('p');
  private image: Rgba | null = null;
  private point: PointEnvelope | null = null;
  private policy: ImagePolicy = { ...DEFAULT_IMAGE_POLICY };
  private id = '';
  private token = 0;
  private ready = false;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  packet: Uint8Array | null = null;
  constructor(private host: HTMLElement, private destroyed: () => void, private status: (text: string, error?: boolean) => void) {
    this.note.className = 'hint';
    this.note.setAttribute('role', 'status');
    this.picker = new PointPicker(this.pickerHost);
    host.append(this.note, this.pickerHost);
    this.clear();
  }
  get points(): boolean { return !!this.point; }
  get loaded(): boolean { return this.ready; }
  async load(images: Rgba[]): Promise<void> {
    this.clear();
    if (!images.length) return;
    const token = this.token;
    this.image = images[images.length - 1];
    this.host.hidden = false;
    this.note.textContent = 'Reading image access limits...';
    try {
      this.point = readPointImage(this.image);
      if (this.point && images.length !== 1) throw new Error('Load a point-locked image on its own, not with other images.');
      this.packet = this.point?.packet ?? null;
      if (!this.packet) for (const decode of [decodeMicrodot, decodePlainQr, decodeCodeArt]) {
        try { const packet = decode(this.image); parsePacket(packet); this.packet = packet; break; } catch { /* another image format */ }
      }
      if (this.point) await verifyPointPicture(this.image, this.point);
      const id = await fingerprint(images);
      if (token !== this.token) return;
      this.id = id;
      this.policy = (this.packet ? parsePacket(this.packet).policy : undefined) ?? images[0].policy ?? { ...DEFAULT_IMAGE_POLICY };
      imageBudget().load(id, this.policy);
      this.ready = true;
      this.pickerHost.hidden = !this.point;
      if (this.point) this.picker.setImage(this.image, this.point.count, this.point);
      this.updateNote();
      this.scheduleExpiry();
    } catch (e) {
      if (token !== this.token) return;
      if (e instanceof ImageLockedError) await this.destroy();
      else { this.ready = false; this.pickerHost.hidden = true; }
      this.status((e as Error).message, true);
    }
  }
  private updateNote(): void {
    this.note.textContent = `${this.points ? 'Image-point lock. ' : ''}${imageBudget().remaining(this.id, this.policy)} unsuccessful attempts remaining. Maximum ${this.policy.loads} loads per browser-tab session.${this.policy.expires ? ` Expires ${new Date(this.policy.expires * 1000).toLocaleString()}.` : ''} Limits are local; copied images can be attacked offline.`;
  }
  private scheduleExpiry(): void {
    clearTimeout(this.timer);
    if (!this.policy.expires) return;
    const left = this.policy.expires * 1000 - Date.now();
    this.timer = setTimeout(() => {
      if (this.policy.expires * 1000 > Date.now()) this.scheduleExpiry();
      else void this.destroy().then(() => this.status(new ImageLockedError('expired').message, true));
    }, Math.max(0, Math.min(left, 2147483647)));
  }
  passcode(typed: string): string {
    if (!this.ready) throw new Error('Choose a readable, available image first.');
    return this.point ? pointPasscode(this.point, this.picker.cells) : typed;
  }
  applyPolicy(packet: Uint8Array): void {
    const policy = parsePacket(packet).policy;
    if (policy) {
      this.policy = policy;
      imageBudget().checkCurrent(this.id, policy, this.running);
      this.scheduleExpiry();
    }
  }
  async readPacket(passcode: string): Promise<Uint8Array> {
    if (!this.ready || !this.image) throw new Error('Choose a readable, available key image first.');
    const token = this.token;
    if (!this.packet) {
      let packet: Uint8Array;
      try { packet = (await findPhoto('lsb', this.image, passcode, (frame) => { parsePacket(frame); })).frame; }
      catch { throw new WrongPassphraseError(); }
      if (token !== this.token) throw new DOMException('Image cleared', 'AbortError');
      this.packet = packet;
    }
    this.applyPolicy(this.packet);
    return this.packet;
  }
  async start(): Promise<(failed: boolean) => Promise<void>> {
    if (!this.ready || this.running) throw new Error('The image is unavailable or still being processed.');
    const token = this.token;
    let refund: () => void;
    try { refund = imageBudget().begin(this.id, this.policy); }
    catch (e) { if (e instanceof ImageLockedError) await this.destroy(); throw e; }
    this.running = true;
    this.picker.setBusy(true);
    let finished = false;
    return async (failed) => {
      if (finished) return;
      finished = true;
      if (!failed) refund();
      if (token !== this.token) return;
      this.running = false;
      this.picker.setBusy(false);
      if (failed) this.picker.reset();
      if (!imageBudget().remaining(this.id, this.policy)) {
        const message = new ImageLockedError('attempts', this.policy.attempts).message;
        await this.destroy(); this.status(message, true);
      } else this.updateNote();
    };
  }
  async run<T>(operation: () => Promise<T>): Promise<T> {
    const finish = await this.start();
    try { const result = await operation(); await finish(false); return result; }
    catch (e) {
      await finish(e instanceof WrongPassphraseError);
      if (e instanceof ExpiredError || e instanceof ImageLockedError) await this.destroy();
      if (!this.ready && e instanceof WrongPassphraseError) throw new ImageLockedError('attempts', this.policy.attempts);
      throw e;
    }
  }
  async destroy(): Promise<void> {
    const token = this.token;
    this.ready = false;
    clearTimeout(this.timer);
    this.pickerHost.hidden = true;
    if (this.image) {
      const canvas = rgbaToCanvas(this.image);
      canvas.className = 'destroyed-image';
      this.host.append(canvas);
      const skip = matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!skip) await poofCanvas(canvas, 1800, () => token !== this.token);
      canvas.remove();
    }
    if (token !== this.token) return;
    this.clear();
    this.destroyed();
  }
  clear(): void {
    this.token++;
    clearTimeout(this.timer);
    this.ready = this.running = false;
    this.point = null;
    this.packet = null;
    this.image = null;
    this.picker.clear();
    this.picker.setBusy(false);
    this.pickerHost.hidden = true;
    this.host.hidden = true;
    this.note.textContent = '';
  }
}
