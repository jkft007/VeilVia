import type { Rgba } from './codeart';
import { rgbaToCanvas } from './imageio';
import { MAX_POINTS, POINT_GRID, TOLERANT_POINT_GRID, pointCells, type ImagePoint, type PointEnvelope } from './pointlock';

export class PointPicker {
  readonly canvas = document.createElement('canvas');
  private source = document.createElement('canvas');
  private viewport = document.createElement('div');
  private count = document.createElement('p');
  private zoom = document.createElement('input');
  private selected: ImagePoint[] = [];
  private envelope?: PointEnvelope;
  private grid = TOLERANT_POINT_GRID;
  private cursor = -1;
  private target?: number;
  private busy = false;
  private observer?: ResizeObserver;
  private resizeFrame = 0;
  constructor(host: HTMLElement, private changed: () => void = () => {}, offerAccuracyTest = true) {
    host.classList.add('point-picker');
    const controls = document.createElement('div');
    controls.className = 'row';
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
    if (offerAccuracyTest) {
      const test = document.createElement('button');
      test.type = 'button';
      test.className = 'ghost small';
      test.textContent = 'Test point accuracy';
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
    this.canvas.setAttribute('aria-label', 'Ordered image points. The full image fits the view initially. Click locations, including the same place more than once, or use arrow keys and Enter or Space to select. Mouse wheel zooms at the cursor. Fit image resets zoom. Drag the bottom-right corner to resize the view.');
    this.canvas.onclick = (event) => {
      if (this.locked() || !this.source.width) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      if (x >= 0 && y >= 0 && x < 1 && y < 1) this.add({ x, y });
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
      const arrows: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.grid, ArrowDown: this.grid };
      if (event.key in arrows) {
        event.preventDefault();
        const start = this.cursor < 0 ? Math.floor(this.grid ** 2 / 2) : this.cursor;
        this.cursor = Math.max(0, Math.min(this.grid ** 2 - 1, start + arrows[event.key]));
        this.draw();
        const x = (this.cursor % this.grid + 0.5) / this.grid * this.canvas.clientWidth;
        const y = (Math.floor(this.cursor / this.grid) + 0.5) / this.grid * this.canvas.clientHeight;
        this.viewport.scrollTo({ left: Math.max(0, x - this.viewport.clientWidth / 2), top: Math.max(0, y - this.viewport.clientHeight / 2) });
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (this.cursor >= 0) this.add({ x: (this.cursor % this.grid + 0.5) / this.grid, y: (Math.floor(this.cursor / this.grid) + 0.5) / this.grid });
      }
    };
    this.viewport.append(this.canvas);
    host.append(controls, this.count, this.viewport);
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.scheduleResize());
      this.observer.observe(this.viewport);
    }
    this.clear();
  }
  private locked() { return this.busy || !!this.canvas.closest('[aria-busy="true"]'); }
  private add(point: ImagePoint) {
    if (this.selected.length >= (this.target ?? MAX_POINTS)) return;
    const nearby = this.target ? undefined : this.selected.find((previous) => Math.abs(previous.x - point.x) <= 0.5 / this.grid && Math.abs(previous.y - point.y) <= 0.5 / this.grid);
    this.selected.push(nearby ?? point);
    this.draw();
    this.changed();
  }
  get cells(): number[] { return pointCells(this.envelope ?? { grid: this.grid }, this.selected); }
  get positions(): ImagePoint[] { return this.selected.map((point) => ({ ...point })); }
  setBusy(value: boolean): void { this.busy = value; this.canvas.setAttribute('aria-disabled', String(value)); }
  setImage(image: Rgba, target?: number, envelope?: PointEnvelope): void {
    rgbaToCanvas(image, this.source);
    this.target = target;
    this.envelope = envelope;
    this.grid = envelope ? envelope.grid ?? POINT_GRID : TOLERANT_POINT_GRID;
    this.reset();
    this.fit();
  }
  reset(): void { this.selected = []; this.cursor = -1; this.draw(); }
  dispose(): void { this.observer?.disconnect(); cancelAnimationFrame(this.resizeFrame); this.clear(); }
  clear(): void {
    this.selected = [];
    this.cursor = -1;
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
}
