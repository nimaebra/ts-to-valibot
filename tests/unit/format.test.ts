import { describe, expect, it } from 'vitest';
import { formatWithPrettier } from '../../src/core/emitter/format';
import { defineConfig } from '../../src/index';

describe('formatWithPrettier', () => {
  it('formats TypeScript', async () => {
    expect(await formatWithPrettier("const a = 'b'")).toBe('const a = "b";\n');
  });

  it('returns code that Prettier cannot parse unchanged', async () => {
    expect(await formatWithPrettier('const = ;')).toBe('const = ;');
  });
});

describe('defineConfig', () => {
  it('returns the config', () => {
    const config = { input: 'a.ts', output: 'b.ts' };
    expect(defineConfig(config)).toBe(config);
  });
});
