import type { Rgba } from './codeart';
import { rgbaToCanvas } from './imageio';
import { detectKeypadRegions } from './keypad';
import { MAX_POINTS, MAX_POINT_REGIONS, POINT_GRID, TOLERANT_POINT_GRID, normalizePointRegions, pointCells, type ImagePoint, type ImageRegion, type PointEnvelope } from './pointlock';

export class PointPicker {
  readonly canvas = document.createElement('canvas');
  private source = document.createElement('canvas');
  private viewport = document.createElement('div');
  private count = document.createElement('p');
  private zoom = document.createElement('input');
  private mode = document.createElement('select');
  private modeLabel = document.createElement('label');
  private regionControls = document.createElement('div');
  private corrections = document.createElement('details');
  private removeRegion = document.createElement('button');
  private editRegions = document.createElement('button');
  private useRegions = document.createElement('button');
  private layout: ImageRegion[] = [];
  private defining = false;
  private removing = false;
  private detectionNotice = '';
  private corner?: ImagePoint;
  private draftEnd?: ImagePoint;
  private dragging = false;
  private pointerId?: number;
  private selected: ImagePoint[] = [];
  private envelope?: PointEnvelope;
  private grid = TOLERANT_POINT_GRID;
  private cursor = -1;
  private target?: number;
  private busy = false;
  private observer?: ResizeObserver;
  private resizeFrame = 0;
  constructor(host: HTMLElement, private changed: () => void = () => {}, private options: { accuracyTest?: boolean; regions?: boolean } = {}) {
    host.classList.add('point-picker');
    const controls = document.createElement('div');
    controls.className = 'row';
    this.modeLabel.textContent = 'Selection mode ';
    this.modeLabel.className = 'point-selection-mode';
    this.mode.append(new Option('Photo landmarks (point tolerance)', 'photo'), new Option('Keypad buttons (find edges)', 'regions'));
    this.mode.setAttribute('aria-label', 'Image selection mode');
    this.mode.onchange = () => {
      this.layout = [];
      this.defining = this.keypad;
      this.detectionNotice = '';
      this.reset();
      if (this.keypad && this.source.width) this.findButtons();
      this.syncRegions();
      this.changed();
    };
    this.modeLabel.append(this.mode);
    controls.append(this.modeLabel);
    const zoomLabel = document.createElement('label');
    zoomLabel.textContent = 'Zoom ';
    this.zoom.type = 'range';
    this.zoom.min = '0.5';
    this.zoom.max = '4';
    this.zoom.step = '0.25';
    this.zoom.value = '1';
    this.zoom.setAttribute('aria-label', 'Image point selection zoom');
    this.zoom.oninput = () => this.resize();
    zoomLabel.append(this.zoom);
    controls.append(zoomLabel);
    const fit = document.createElement('button');
    fit.type = 'button';
    fit.className = 'ghost small';
    fit.textContent = 'Fit image';
    fit.onclick = () => this.fit();
    controls.append(fit);
    for (const [label, action] of [
      ['Undo point', () => { this.selected.pop(); }],
      ['Start points again', () => { this.selected = []; }],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ghost small';
      button.textContent = label;
      button.onclick = () => { if (!this.locked()) { action(); this.draw(); this.changed(); } };
      controls.append(button);
    }
    if (options.accuracyTest !== false) {
      const test = document.createElement('button');
      test.type = 'button';
      test.className = 'ghost small';
      test.textContent = 'Test point accuracy';
      test.hidden = true;
      test.onclick = async () => {
        if (this.locked() || !this.source.width) return;
        try {
          const { showPointAccuracy } = await import('./pointaccuracyui');
          if (this.locked() || !this.source.width) return;
          const image = this.source.getContext('2d')!.getImageData(0, 0, this.source.width, this.source.height);
          showPointAccuracy(image);
        } catch {
          this.count.textContent = 'Could not open the accuracy test. Reload the page and try again.';
        }
      };
      controls.append(test);
    }
    this.count.className = 'hint';
    this.count.setAttribute('role', 'status');
    this.viewport.className = 'point-viewport';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('role', 'application');
    this.canvas.setAttribute('aria-label', 'Ordered image selections. The full image fits initially. Select points or keypad buttons in order, including repeats. Arrow keys move and Enter or Space selects. Keypad buttons are detected automatically; confirm all outlines before entering a sequence. Correct outlines allows removing buttons and drawing missing ones. Mouse wheel zooms; Fit image restores the full view.');
    this.canvas.onclick = (event) => {
      if (this.locked() || !this.source.width) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      if (this.defining) {
        if (this.removing && x >= 0 && y >= 0 && x < 1 && y < 1) this.removeButton(pointCells({ regions: this.layout }, [{ x, y }])[0]);
        return;
      }
      if (x >= 0 && y >= 0 && x < 1 && y < 1) this.add({ x, y });
    };
    const pointerPoint = (event: PointerEvent): ImagePoint => {
      const rect = this.canvas.getBoundingClientRect();
      return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
    };
    this.canvas.onpointerdown = (event) => {
      if (!this.defining || this.removing || !this.corrections.open || this.locked() || this.dragging || event.button !== 0 || !this.source.width) return;
      event.preventDefault();
      this.canvas.focus({ preventScroll: true });
      this.canvas.setPointerCapture(event.pointerId);
      this.pointerId = event.pointerId;
      this.corner = this.draftEnd = pointerPoint(event);
      this.dragging = true;
      this.draw();
    };
    this.canvas.onpointermove = (event) => {
      if (!this.dragging || event.pointerId !== this.pointerId) return;
      this.draftEnd = pointerPoint(event);
      this.draw();
    };
    this.canvas.onpointerup = (event) => {
      if (!this.dragging || event.pointerId !== this.pointerId) return;
      this.dragging = false;
      this.pointerId = undefined;
      if (this.locked()) { this.corner = this.draftEnd = undefined; this.draw(); return; }
      this.addRegion(pointerPoint(event));
    };
    this.canvas.onpointercancel = (event) => {
      if (event.pointerId !== this.pointerId) return;
      this.pointerId = undefined; this.dragging = false; this.corner = this.draftEnd = undefined; this.draw();
    };
    this.canvas.addEventListener('wheel', (event) => {
      if (!this.source.width || !event.deltaY) return;
      event.preventDefault();
      const before = this.canvas.getBoundingClientRect();
      const x = (event.clientX - before.left) / before.width;
      const y = (event.clientY - before.top) / before.height;
      this.zoom.value = String(Math.max(0.5, Math.min(4, Number(this.zoom.value) + (event.deltaY < 0 ? 0.25 : -0.25))));
      this.resize();
      const after = this.canvas.getBoundingClientRect();
      this.viewport.scrollLeft += after.left + x * after.width - event.clientX;
      this.viewport.scrollTop += after.top + y * after.height - event.clientY;
    }, { passive: false });
    this.canvas.onkeydown = (event) => {
      if (this.locked()) return;
      if (this.keypad && (!this.defining || this.removing)) {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
          event.preventDefault();
          this.cursor = this.cursor < 0 ? 0 : Math.max(0, Math.min(this.layout.length - 1, this.cursor + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)));
          this.draw();
          const region = this.layout[this.cursor];
          if (region) this.scrollToPoint({ x: (region.left + region.right) / 2, y: (region.top + region.bottom) / 2 });
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          const region = this.layout[this.cursor];
          if (region) {
            if (this.removing) this.removeButton(this.cursor);
            else this.add({ x: (region.left + region.right) / 2, y: (region.top + region.bottom) / 2 });
          }
        }
        return;
      }
      const arrows: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.grid, ArrowDown: this.grid };
      if (event.key in arrows) {
        event.preventDefault();
        const start = this.cursor < 0 ? Math.floor(this.grid ** 2 / 2) : this.cursor;
        this.cursor = Math.max(0, Math.min(this.grid ** 2 - 1, start + arrows[event.key]));
        this.draw();
        this.scrollToPoint({ x: (this.cursor % this.grid + 0.5) / this.grid, y: (Math.floor(this.cursor / this.grid) + 0.5) / this.grid });
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (this.cursor >= 0) {
          const point = { x: (this.cursor % this.grid + 0.5) / this.grid, y: (Math.floor(this.cursor / this.grid) + 0.5) / this.grid };
          if (!this.defining) this.add(point);
          else if (this.corrections.open) {
            if (this.corner) this.addRegion(point);
            else { this.corner = this.draftEnd = point; this.draw(); }
          }
        }
      }
    };
    this.regionControls.className = 'row';
    const find = document.createElement('button');
    find.type = 'button'; find.className = 'ghost small'; find.textContent = 'Find buttons';
    find.onclick = () => { if (!this.locked() && this.source.width) { this.findButtons(); this.changed(); } };
    const summary = document.createElement('summary');
    summary.textContent = 'Correct outlines';
    const manualControls = document.createElement('div');
    manualControls.className = 'row';
    this.corrections.append(summary, manualControls);
    this.corrections.ontoggle = () => {
      if (!this.corrections.open) { this.removing = false; this.corner = this.draftEnd = undefined; }
      this.syncRegions(); this.draw();
    };
    for (const [label, action] of [
      ['Undo region', () => { this.layout.pop(); }],
      ['Clear regions', () => { this.layout = []; }],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'ghost small'; button.textContent = label;
      button.onclick = () => {
        if (this.locked()) return;
        action(); this.removing = false; this.reset(); this.syncRegions(); this.changed();
      };
      manualControls.append(button);
    }
    this.removeRegion.type = 'button'; this.removeRegion.className = 'ghost small';
    this.removeRegion.textContent = 'Remove a button';
    this.removeRegion.onclick = () => {
      if (this.locked()) return;
      this.reset(); this.removing = !this.removing; this.syncRegions(); this.draw();
    };
    manualControls.append(this.removeRegion);
    this.useRegions.type = this.editRegions.type = 'button';
    this.useRegions.className = 'primary small'; this.editRegions.className = 'ghost small';
    this.useRegions.textContent = 'Confirm buttons & enter sequence';
    this.editRegions.textContent = 'Review keypad buttons';
    this.useRegions.onclick = () => {
      if (this.locked() || this.layout.length < 2) return;
      this.defining = false; this.removing = false; this.reset(); this.syncRegions(); this.changed();
    };
    this.editRegions.onclick = () => {
      if (this.locked()) return;
      this.defining = true; this.removing = false; this.reset(); this.syncRegions(); this.changed();
    };
    this.regionControls.append(find, this.useRegions, this.corrections);
    this.viewport.append(this.canvas);
    host.append(controls, this.regionControls, this.editRegions, this.count, this.viewport);
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.scheduleResize());
      this.observer.observe(this.viewport);
    }
    this.clear();
  }
  private get keypad(): boolean { return this.mode.value === 'regions'; }
  get regions(): ImageRegion[] | undefined { return this.keypad ? this.layout.map((region) => ({ ...region })) : undefined; }
  get editingRegions(): boolean { return this.defining; }
  private syncRegions(): void {
    this.modeLabel.hidden = this.target !== undefined || this.options.regions === false;
    this.regionControls.hidden = !this.keypad || !this.defining;
    this.editRegions.hidden = !this.keypad || this.defining || this.target !== undefined;
    this.useRegions.disabled = this.layout.length < 2 || this.busy;
    this.removeRegion.textContent = this.removing ? 'Done removing buttons' : 'Remove a button';
    this.removeRegion.setAttribute('aria-pressed', String(this.removing));
    this.canvas.classList.toggle('defining-regions', this.defining && this.corrections.open);
  }
  private findButtons(): void {
    const ctx = this.source.getContext('2d')!;
    const image = ctx.getImageData(0, 0, this.source.width, this.source.height);
    this.layout = detectKeypadRegions(image);
    this.defining = true; this.removing = false; this.corrections.open = !this.layout.length;
    this.detectionNotice = this.layout.length
      ? `Found ${this.layout.length} possible buttons locally from the picture edges.`
      : 'No clear keypad layout found. Use Photo landmarks instead, or draw the buttons under Correct outlines.';
    this.reset(); this.syncRegions();
  }
  private removeButton(index: number): void {
    if (index >= this.layout.length) return;
    this.layout.splice(index, 1);
    this.cursor = Math.min(this.cursor, this.layout.length - 1);
    this.syncRegions(); this.draw(); this.changed();
  }
  private scrollToPoint(point: ImagePoint): void {
    this.viewport.scrollTo({ left: Math.max(0, point.x * this.canvas.clientWidth - this.viewport.clientWidth / 2), top: Math.max(0, point.y * this.canvas.clientHeight - this.viewport.clientHeight / 2) });
  }
  private addRegion(end: ImagePoint): void {
    const start = this.corner;
    this.corner = this.draftEnd = undefined;
    if (!start) return;
    try {
      if (Math.abs(end.x - start.x) * this.source.width < 2 || Math.abs(end.y - start.y) * this.source.height < 2) throw new Error('Draw a rectangle with width and height around the whole button.');
      this.layout = normalizePointRegions([...this.layout, { left: Math.min(start.x, end.x), top: Math.min(start.y, end.y), right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y) }]);
      this.syncRegions(); this.draw(); this.changed();
    } catch (error) {
      this.draw();
      this.count.textContent += ` ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  private locked() { return this.busy || !!this.canvas.closest('[aria-busy="true"]'); }
  private add(point: ImagePoint) {
    if (this.selected.length >= (this.target ?? MAX_POINTS)) return;
    if (this.keypad && pointCells({ regions: this.layout }, [point])[0] === this.layout.length) {
      this.draw();
      this.count.textContent += ' Click inside an outlined keypad button; gaps do not add a step.';
      return;
    }
    const nearby = this.target || this.keypad ? undefined : this.selected.find((previous) => Math.abs(previous.x - point.x) <= 0.5 / this.grid && Math.abs(previous.y - point.y) <= 0.5 / this.grid);
    this.selected.push(nearby ?? point);
    this.draw();
    this.changed();
  }
  get cells(): number[] { return pointCells(this.envelope ?? (this.keypad ? { regions: this.layout } : { grid: this.grid }), this.selected); }
  get positions(): ImagePoint[] { return this.selected.map((point) => ({ ...point })); }
  setBusy(value: boolean): void { this.busy = value; this.mode.disabled = value; this.syncRegions(); this.canvas.setAttribute('aria-disabled', String(value)); }
  setImage(image: Rgba, target?: number, envelope?: PointEnvelope): void {
    rgbaToCanvas(image, this.source);
    this.target = target;
    this.envelope = envelope;
    this.layout = envelope?.regions?.map((region) => ({ ...region })) ?? [];
    this.detectionNotice = '';
    this.removing = false;
    if (target !== undefined) this.mode.value = envelope?.regions ? 'regions' : 'photo';
    this.defining = target === undefined && this.keypad;
    this.grid = envelope ? envelope.grid ?? POINT_GRID : TOLERANT_POINT_GRID;
    this.reset();
    if (this.defining) this.findButtons();
    this.syncRegions();
    this.fit();
  }
  reset(): void { this.selected = []; this.cursor = -1; this.corner = this.draftEnd = undefined; this.dragging = false; this.pointerId = undefined; this.draw(); }
  dispose(): void { this.observer?.disconnect(); cancelAnimationFrame(this.resizeFrame); this.clear(); }
  clear(): void {
    this.selected = [];
    this.cursor = -1;
    this.layout = [];
    this.detectionNotice = '';
    this.removing = false;
    this.corner = this.draftEnd = undefined;
    this.dragging = this.defining = false;
    this.pointerId = undefined;
    this.syncRegions();
    this.source.width = this.source.height = this.canvas.width = this.canvas.height = 0;
    this.count.textContent = '';
  }
  private fit(): void {
    this.zoom.value = '1';
    this.resize();
    this.viewport.scrollTo({ left: 0, top: 0 });
    // A hidden panel may become visible without an observable size change.
    this.scheduleResize();
  }
  private scheduleResize(): void {
    if (this.resizeFrame) return;
    this.resizeFrame = requestAnimationFrame(() => { this.resizeFrame = 0; this.resize(); });
  }
  private resize(): void {
    const availableWidth = this.viewport.clientWidth;
    const availableHeight = this.viewport.clientHeight;
    if (!this.source.width || !availableWidth || !availableHeight) return;
    const scale = Math.min(availableWidth / this.source.width, availableHeight / this.source.height);
    const width = this.source.width * scale * Number(this.zoom.value);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${width * this.source.height / this.source.width}px`;
    this.draw();
  }
  private draw(): void {
    if (!this.source.width) return;
    this.canvas.width = this.source.width;
    this.canvas.height = this.source.height;
    const ctx = this.canvas.getContext('2d')!;
    ctx.drawImage(this.source, 0, 0);
    if (this.keypad) { this.drawRegions(ctx); return; }
    const w = this.canvas.width / this.grid;
    const h = this.canvas.height / this.grid;
    const legacy = !!this.envelope && !this.envelope.offsets;
    ctx.lineWidth = Math.max(1, this.canvas.width / 1000);
    for (let i = 1; legacy && i < this.grid; i++) {
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.beginPath(); ctx.moveTo(i * w, 0); ctx.lineTo(i * w, this.canvas.height); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * h); ctx.lineTo(this.canvas.width, i * h); ctx.stroke();
    }
    if (this.cursor >= 0) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3;
      ctx.strokeRect(this.cursor % this.grid * w, Math.floor(this.cursor / this.grid) * h, w, h);
    }
    const markers: ImagePoint[] = [];
    const cells = this.cells;
    const markerKeys: string[] = [];
    const order = this.selected.map((point, step) => {
      const key = `${cells[step]}:${this.envelope?.offsets?.[step * 2] ?? ''}:${this.envelope?.offsets?.[step * 2 + 1] ?? ''}`;
      let index = this.envelope ? markerKeys.indexOf(key) : markers.findIndex((previous) => Math.abs(previous.x - point.x) <= 0.5 / this.grid && Math.abs(previous.y - point.y) <= 0.5 / this.grid);
      if (index < 0) { index = markers.length; markers.push(point); markerKeys.push(key); }
      return index + 1;
    });
    markers.forEach((point, index) => {
      const x = legacy ? Math.floor(point.x * this.grid) * w : point.x * this.canvas.width - w / 2;
      const y = legacy ? Math.floor(point.y * this.grid) * h : point.y * this.canvas.height - h / 2;
      ctx.fillStyle = 'rgba(14,15,28,0.5)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#d4caff';
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.max(12, Math.min(w, h) * 0.65)}px system-ui`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(index + 1), Math.max(w / 2, Math.min(this.canvas.width - w / 2, x + w / 2)), Math.max(h / 2, Math.min(this.canvas.height - h / 2, y + h / 2)));
    });
    this.count.textContent = `${this.selected.length}${this.target ? ` of ${this.target}` : ''} points selected.${this.selected.length ? ` Click order: ${order.join(', ')}.` : ''} ${legacy ? 'Older image: use the original grid regions.' : 'Small placement differences are accepted (about 3% of image width/height around each original point).'} ${this.target ? 'Repeat the sender\'s locations and repeated clicks in the same order.' : `Choose 6 to ${MAX_POINTS} points in order; nearby repeat clicks snap to the same location.`} The full image fits at the default zoom. Mouse wheel zooms at the cursor; Fit image restores the full view. Drag the bottom-right corner to resize the view.`;
  }
  private drawRegions(ctx: CanvasRenderingContext2D): void {
    const cells = this.cells;
    const box = (region: ImageRegion, label?: string, active = false) => {
      const x = region.left * this.canvas.width, y = region.top * this.canvas.height;
      const w = (region.right - region.left) * this.canvas.width, h = (region.bottom - region.top) * this.canvas.height;
      ctx.lineWidth = Math.max(2, this.canvas.width / 400);
      ctx.strokeStyle = active ? '#fff' : '#d4caff';
      ctx.fillStyle = active ? 'rgba(119,103,216,0.35)' : 'rgba(14,15,28,0.16)';
      ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
      if (label) {
        ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(12, Math.min(w, h) * 0.25)}px system-ui`;
        ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(label, x + 3, y + 3);
      }
    };
    this.layout.forEach((region, index) => box(region, String(index + 1), cells.includes(index) || (!this.defining || this.removing) && this.cursor === index));
    if (this.corner && this.draftEnd) box({ left: Math.min(this.corner.x, this.draftEnd.x), top: Math.min(this.corner.y, this.draftEnd.y), right: Math.max(this.corner.x, this.draftEnd.x), bottom: Math.max(this.corner.y, this.draftEnd.y) });
    if (this.defining && !this.removing && this.corrections.open && this.cursor >= 0) {
      const x = (this.cursor % this.grid + 0.5) / this.grid * this.canvas.width;
      const y = (Math.floor(this.cursor / this.grid) + 0.5) / this.grid * this.canvas.height;
      ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.moveTo(x - 8, y); ctx.lineTo(x + 8, y); ctx.moveTo(x, y - 8); ctx.lineTo(x, y + 8); ctx.stroke();
    }
    this.count.textContent = this.defining
      ? `${this.detectionNotice} ${this.layout.length} of at most ${MAX_POINT_REGIONS} button outlines. Check every button, including unused ones: automatic detection can miss buttons or include other shapes. Confirm buttons & enter sequence when the complete layout is correct. The full layout is public, never the chosen sequence.${this.corrections.open ? this.removing ? ' Click an incorrect outline to remove it, or use arrows and Enter/Space. Choose Done removing buttons to draw missing ones.' : ' Drag around missing buttons, or use arrows and Enter/Space to choose opposite corners. Remove a button deletes incorrect outlines. At least two non-overlapping buttons are required.' : ' Open Correct outlines to remove incorrect buttons or draw missing ones.'}`
      : `${this.selected.length}${this.target ? ` of ${this.target}` : ''} selections.${cells.length ? ` Key sequence: ${cells.map((cell) => cell + 1).join(', ')}.` : ''} Click anywhere inside each outlined button in the correct order; repeated keys are allowed.${this.target ? ' The image supplies this keypad layout automatically.' : ' Choose 6 to 16 keys. Editing the layout clears the sequence.'} The full image fits by default; zoom and Fit image do not change the keys.`;
  }
}
