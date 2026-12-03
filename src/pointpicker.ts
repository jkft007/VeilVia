import type { Rgba } from './codeart';
import { rgbaToCanvas } from './imageio';
import { MAX_POINTS, POINT_GRID, pointCell } from './pointlock';

export class PointPicker {
  readonly canvas = document.createElement('canvas');
  private source = document.createElement('canvas');
  private viewport = document.createElement('div');
  private count = document.createElement('p');
  private zoom = document.createElement('input');
  private selected: number[] = [];
  private cursor = -1;
  private target?: number;
  private busy = false;
  constructor(host: HTMLElement, private changed: () => void = () => {}) {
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
    this.count.className = 'hint';
    this.count.setAttribute('role', 'status');
    this.viewport.className = 'point-viewport';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('role', 'application');
    this.canvas.setAttribute('aria-label', 'Ordered image points. Click grid regions, including the same region more than once, or use arrow keys and Enter or Space to select. Zoom and scroll for detail.');
    this.canvas.onclick = (event) => {
      if (this.locked() || !this.source.width) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      if (x >= 0 && y >= 0 && x < 1 && y < 1) this.add(pointCell(x, y));
    };
    this.canvas.onkeydown = (event) => {
      if (this.locked()) return;
      const arrows: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -POINT_GRID, ArrowDown: POINT_GRID };
      if (event.key in arrows) {
        event.preventDefault();
        const start = this.cursor < 0 ? Math.floor(POINT_GRID ** 2 / 2) : this.cursor;
        this.cursor = Math.max(0, Math.min(POINT_GRID ** 2 - 1, start + arrows[event.key]));
        this.draw();
        const x = (this.cursor % POINT_GRID + 0.5) / POINT_GRID * this.canvas.clientWidth;
        const y = (Math.floor(this.cursor / POINT_GRID) + 0.5) / POINT_GRID * this.canvas.clientHeight;
        this.viewport.scrollTo({ left: Math.max(0, x - this.viewport.clientWidth / 2), top: Math.max(0, y - this.viewport.clientHeight / 2) });
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (this.cursor >= 0) this.add(this.cursor);
      }
    };
    this.viewport.append(this.canvas);
    host.append(controls, this.count, this.viewport);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.resize()).observe(this.viewport);
    this.clear();
  }
  private locked() { return this.busy || !!this.canvas.closest('[aria-busy="true"]'); }
  private add(cell: number) {
    if (this.selected.length >= (this.target ?? MAX_POINTS)) return;
    this.selected.push(cell);
    this.draw();
    this.changed();
  }
  get cells(): number[] { return this.selected.slice(); }
  setBusy(value: boolean): void { this.busy = value; this.canvas.setAttribute('aria-disabled', String(value)); }
  setImage(image: Rgba, target?: number): void {
    rgbaToCanvas(image, this.source);
    this.target = target;
    this.reset();
    this.zoom.value = '1';
    this.resize();
  }
  reset(): void { this.selected = []; this.cursor = -1; this.draw(); }
  clear(): void {
    this.selected = [];
    this.cursor = -1;
    this.source.width = this.source.height = this.canvas.width = this.canvas.height = 0;
    this.count.textContent = '';
  }
  private resize(): void {
    if (!this.source.width) return;
    const width = Math.min(this.source.width, this.viewport.clientWidth || 660) * Number(this.zoom.value);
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
    const w = this.canvas.width / POINT_GRID;
    const h = this.canvas.height / POINT_GRID;
    ctx.lineWidth = Math.max(1, this.canvas.width / 1000);
    for (let i = 1; i < POINT_GRID; i++) {
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.beginPath(); ctx.moveTo(i * w, 0); ctx.lineTo(i * w, this.canvas.height); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * h); ctx.lineTo(this.canvas.width, i * h); ctx.stroke();
    }
    if (this.cursor >= 0) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3;
      ctx.strokeRect(this.cursor % POINT_GRID * w, Math.floor(this.cursor / POINT_GRID) * h, w, h);
    }
    const markers = new Map<number, number>();
    for (const cell of this.selected) if (!markers.has(cell)) markers.set(cell, markers.size + 1);
    markers.forEach((label, cell) => {
      const x = cell % POINT_GRID * w;
      const y = Math.floor(cell / POINT_GRID) * h;
      ctx.fillStyle = 'rgba(14,15,28,0.85)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#d4caff';
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.max(12, Math.min(w, h) * 0.65)}px system-ui`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(label), x + w / 2, y + h / 2);
    });
    this.count.textContent = `${this.selected.length}${this.target ? ` of ${this.target}` : ''} points selected.${this.selected.length ? ` Click order: ${this.selected.map((cell) => markers.get(cell)).join(', ')}.` : ''} ${this.target ? 'Repeat the sender\'s regions and repeated clicks in the same order.' : `Choose 6 to ${MAX_POINTS} points in order. You can click the same region more than once.`}`;
  }
}
