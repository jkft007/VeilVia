import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('lazy-loaded reveal animations', () => {
  it('main loads the animation code with a dynamic import, never a static one', () => {
    const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(source).toContain("import('./reveal-anim')");
    const staticImports = [...source.matchAll(/^import\s+(?!type\b)[^;]*from\s+'\.\/reveal-anim'/gm)];
    expect(staticImports).toHaveLength(0);
  });

  it('the point-picture generator is independent of reveal animations', () => {
    for (const name of ['imageaccessui', 'pointpictures']) {
      const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
      expect(source).not.toContain("'./reveal-anim'");
    }
  });

  it('the style list lives in a module that does not import the animations', () => {
    const styles = readFileSync(new URL('../src/reveal-styles.ts', import.meta.url), 'utf8');
    expect(styles).not.toMatch(/from\s+'\.\/reveal-anim'/);
    expect(styles).toContain('export const STYLES');
  });
});
