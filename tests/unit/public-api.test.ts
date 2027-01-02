import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as api from '../../src/index';

const root = path.resolve(import.meta.dirname, '../..');

describe('public API', () => {
  it('exports only what docs/stability.md promises', () => {
    expect(Object.keys(api).toSorted()).toEqual([
      'defaultGetSchemaName',
      'defineConfig',
      'formatWithPrettier',
      'generate',
    ]);
  });

  it('describes schemas without internal details', () => {
    const { schemas } = api.generate({
      sourceText: `
        enum Hidden { A = 'a' }
        interface Model { /** @default 1 */ readonly a: number; b: Hidden; next?: Model }
        export { Model as Renamed };`,
      objectMode: 'looseObject',
    });
    expect(schemas).toContainEqual({
      sourceName: 'Model',
      exportName: 'Renamed',
      schemaName: 'modelSchema',
      exported: true,
      isRecursive: true,
      kind: 'interface',
    });
  });

  it('accepts `format` only in config files', () => {
    expectTypeOf<api.ConfigEntry>().toHaveProperty('format');
    expectTypeOf<api.GenerateOptions>().not.toHaveProperty('format');
  });
});

describe('docs/diagnostics.md', () => {
  it('lists every code in the source, and nothing else', () => {
    const files = fs.globSync('src/core/**/*.ts', { cwd: root });
    const source = files.map((file) => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
    const docs = fs.readFileSync(path.join(root, 'docs/diagnostics.md'), 'utf8');

    const used = source.matchAll(/['`]([A-Z]+(?:_[A-Z]+)+)(?:'|\$\{)/g);
    const documented = docs.matchAll(/`([A-Z]+(?:_[A-Z]+)+)…?`/g);
    const list = (matches: Iterable<RegExpExecArray>) =>
      [...new Set(Array.from(matches, ([, code]) => code!))].toSorted();
    expect(list(documented)).toEqual(list(used));
  });
});
