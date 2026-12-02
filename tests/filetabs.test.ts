import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileTabFromHash, fileTabHash, showFileTab } from '../src/filesui';

afterEach(() => vi.unstubAllGlobals());

describe('file sub-tabs', () => {
  it('opens new file links and keeps older recipient links on decryption', () => {
    expect(fileTabFromHash('#files/encrypt')).toBe('encrypt');
    expect(fileTabFromHash('#files/decrypt')).toBe('decrypt');
    expect(fileTabFromHash('#files')).toBe('decrypt');
    expect(fileTabFromHash('#reveal')).toBeNull();
    expect(fileTabFromHash('#files/unknown')).toBeNull();
  });

  it('shows only the selected controls, updates accessible tabs, and remembers the selection', () => {
    const nodes = new Map<string, { hidden: boolean; tabIndex: number; attributes: Map<string, string>; setAttribute: (name: string, value: string) => void }>();
    for (const id of ['file-tab-encrypt', 'file-tab-decrypt', 'file-panel-encrypt', 'file-panel-decrypt']) {
      const attributes = new Map<string, string>();
      nodes.set(id, { hidden: false, tabIndex: 0, attributes, setAttribute: (name, value) => { attributes.set(name, value); } });
    }
    vi.stubGlobal('document', { getElementById: (id: string) => nodes.get(id) });
    showFileTab('decrypt');
    expect(nodes.get('file-panel-encrypt')!.hidden).toBe(true);
    expect(nodes.get('file-panel-decrypt')!.hidden).toBe(false);
    expect(nodes.get('file-tab-decrypt')!.attributes.get('aria-selected')).toBe('true');
    expect(nodes.get('file-tab-encrypt')!.tabIndex).toBe(-1);
    expect(nodes.get('file-tab-decrypt')!.tabIndex).toBe(0);
    expect(fileTabHash()).toBe('#files/decrypt');
    showFileTab('encrypt');
    expect(nodes.get('file-panel-encrypt')!.hidden).toBe(false);
    expect(nodes.get('file-panel-decrypt')!.hidden).toBe(true);
    expect(fileTabHash()).toBe('#files/encrypt');
    showFileTab();
    expect(nodes.get('file-panel-encrypt')!.hidden).toBe(false);
  });
});
