import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { version } from '../../package.json';
import { main } from '../../src/cli/main';
import { type TestProject, createProject } from '../helpers/project';

const MODEL = `export interface Model {
  /** The kind */
  kind: { type: 'a'; a: 1 } | { type: 'b'; b: 1 };
}
interface Hidden { a: 1 }
export enum E { A = 'a' }
`;

let output: string[];

beforeEach(() => {
  output = [];
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void output.push(args.join(' ')));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function run(project: TestProject, ...args: string[]) {
  output = [];
  vi.spyOn(process, 'cwd').mockReturnValue(project.directory);
  const exitCode = await main(['node', 'ts-to-valibot', ...args]);
  return { exitCode, output: output.join('\n') };
}

describe('single file mode', () => {
  it('writes a formatted, verified schema file', async () => {
    const project = createProject({ 'src/model.ts': MODEL, '.prettierrc': '{"semi":false}' });
    const result = await run(project, 'src/model.ts', 'src/generated/model.valibot.ts');

    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.output).toMatch(
      /^ts-to-valibot: generated 2 schema\(s\) from src.model\.ts -> .* \(\d+ms\)$/,
    );
    const code = project.read('src/generated/model.valibot.ts');
    expect(code).toContain('import * as v from "valibot"\n');
    expect(code).toContain('from "../model"\n');
  });

  it.each<[string[], RegExp | string]>([
    [['--all'], 'hiddenSchema'],
    [['--import-style', 'named'], /import \{.*object.*\} from 'valibot'/],
    [['--object-mode=strictObject'], 'v.strictObject('],
    [['--enum-strategy', 'picklist'], 'v.picklist('],
    [['--metadata', 'none'], /^(?![\s\S]*description)/],
    [['--metadata', 'metadata'], 'v.metadata('],
    [['--no-variant'], 'v.union('],
    [['--keep-comments'], '/** The kind */'],
  ])('supports %s', async (flags, expected) => {
    const project = createProject({ 'model.ts': MODEL });
    const { exitCode } = await run(project, 'model.ts', 'out.ts', '--no-format', ...flags);
    expect(exitCode).toBe(0);
    expect(project.read('out.ts')).toMatch(
      typeof expected === 'string' ? RegExp(expected.replaceAll(/[.*()/]/g, '\\$&')) : expected,
    );
  });

  it('still writes the file when there are errors, unless --strict is used', async () => {
    const project = createProject({ 'model.ts': 'export type User_a = 1; export type UserA = 2;' });

    const lenient = await run(project, 'model.ts', 'out.ts');
    expect(lenient.exitCode).toBe(1);
    expect(lenient.output).toContain('[ERROR] DUPLICATE_SCHEMA_NAME [UserA] (model.ts:1:');
    expect(lenient.output).toContain('with 1 error(s)');
    expect(project.exists('out.ts')).toBe(true);

    const strict = await run(project, 'model.ts', 'strict.ts', '--strict');
    expect(strict.exitCode).toBe(1);
    expect(strict.output).toContain('strict.ts was not written');
    expect(project.exists('strict.ts')).toBe(false);
  });

  it('treats unsupported types as warnings, or as errors with --strict', async () => {
    const project = createProject({ 'model.ts': 'export type Slug = Uppercase<string>;' });
    const lenient = await run(project, 'model.ts', 'out.ts');
    expect(lenient.exitCode).toBe(0);
    expect(lenient.output).toContain('[WARN] UNSUPPORTED_TEMPLATE_LITERAL [Slug] (model.ts:1:');
    expect((await run(project, 'model.ts', 'out.ts', '--strict')).exitCode).toBe(1);
  });

  it('warns when valibot is not installed', async () => {
    const project = createProject({ 'a/model.ts': 'export type A = string;' });
    const { rmSync } = await import('node:fs');
    rmSync(`${project.directory}/node_modules`);
    const result = await run(project, 'a/model.ts', 'a/out.ts');
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.output).toContain('VALIBOT_NOT_FOUND');
    expect(
      (await run(project, 'a/model.ts', 'a/out.ts', '--skip-validation')).output,
    ).not.toContain('VALIBOT_NOT_FOUND');
  });

  it('adds file extensions for projects that use Node.js module resolution', async () => {
    const project = createProject({
      'model.ts': MODEL,
      'types.d.ts': 'export interface T { t?: T }',
      'tsconfig.json': '{"compilerOptions":{"module":"NodeNext"}}',
      'bundler.json': '{"compilerOptions":{"module":"NodeNext","moduleResolution":"Bundler"}}',
    });
    await run(project, 'model.ts', 'out.ts');
    expect(project.read('out.ts')).toContain('from "./model.js"');
    await run(project, 'types.d.ts', 'types.valibot.ts');
    expect(project.read('types.valibot.ts')).toContain('from "./types.js"');
    await run(project, 'model.ts', 'out.ts', '--tsconfig', 'bundler.json');
    expect(project.read('out.ts')).toContain('from "./model"');
  });
});

describe('usage errors', () => {
  it.each([
    [['model.ts'], 'Missing output path'],
    [[], 'create a ts-to-valibot.config.ts'],
    [['--config', 'missing.config.ts'], 'Config file not found: missing.config.ts'],
    [['none.ts', 'out.ts'], 'Input file not found'],
    [['model.ts', './model.ts'], 'must be different files'],
    [['model.ts', 'out.ts', '--import-style', 'bogus'], 'Unknown import style "bogus"'],
    [['model.ts', 'out.ts', '--object-mode', 'nope'], 'Use one of: object, strictObject'],
    [['model.ts', 'out.ts', '--enum-strategy', 'x'], 'Unknown enum strategy "x"'],
    [['model.ts', 'out.ts', '--metadata', 'x'], 'Unknown metadata mode "x"'],
    [['model.ts', 'out.ts', '--tsconfig', 'missing.json'], 'tsconfig file not found'],
    [['model.ts', 'out.ts', '--tsconfig'], 'value is missing'],
    [['model.ts', 'out.ts', '--unknown'], 'Unknown option `--unknown`'],
  ])('reports %j in one line and leaves files alone', async (args, message) => {
    const project = createProject({ 'model.ts': MODEL });
    const result = await run(project, ...args);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output.split('\n')).toHaveLength(1);
    expect(project.read('model.ts')).toBe(MODEL);
    expect(project.exists('out.ts')).toBe(false);
  });

  it('prints help and the package version', async () => {
    const project = createProject({});
    expect(await run(project, '--help')).toMatchObject({
      exitCode: 0,
      output: expect.stringContaining('--import-style <style>') as string,
    });
    expect(await run(project, '--version')).toMatchObject({
      exitCode: 0,
      output: expect.stringContaining(`ts-to-valibot/${version}`) as string,
    });
  });
});

describe('config files', () => {
  const COMMON = 'export interface Address { city: string }';
  const USER = `import type { Address } from './common';
    export interface User { home: Address }
    export interface Extended extends Address { a: 1 }`;
  const ENTRIES = `[
    { name: 'common', input: 'src/common.ts', output: 'out/common.valibot.ts' },
    { name: 'user', input: 'src/user.ts', output: 'out/deep/user.valibot.ts', testOutput: 'out/user.check.ts' },
  ]`;

  it.each([
    ['ts-to-valibot.config.ts', `import { defineConfig } from 'ts-to-valibot';\nexport default `],
    ['ts-to-valibot.config.mjs', 'export default '],
    ['ts-to-valibot.config.cjs', 'module.exports = '],
  ])('links entries from %s', async (file, prefix) => {
    const isTypeScript = file.endsWith('.ts');
    const project = createProject({
      'src/common.ts': COMMON,
      'src/user.ts': USER,
      [file]: isTypeScript ? `export default ${ENTRIES} as const;` : `${prefix}${ENTRIES}`,
    });
    const result = await run(project);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.output).not.toMatch(/ERROR|WARN/);
    expect(project.read('out/deep/user.valibot.ts')).toContain(
      "import { addressSchema } from '../common.valibot'".replaceAll("'", '"'),
    );
    expect(project.read('out/user.check.ts')).toContain('_check_User');
  });

  it('runs a named entry, or a config at another path', async () => {
    const project = createProject({
      'src/common.ts': COMMON,
      'src/user.ts': USER,
      'ts-to-valibot.config.mjs': `export default ${ENTRIES}`,
      'other/single.mjs': `export default { input: 'src/common.ts', output: 'single.ts' }`,
    });
    await run(project, '--config', 'common');
    expect(project.exists('out/common.valibot.ts')).toBe(true);
    expect(project.exists('out/deep/user.valibot.ts')).toBe(false);

    await run(project, '--config', 'other/single.mjs');
    expect(project.exists('single.ts')).toBe(true);

    const missing = await run(project, '--config', 'nobody');
    expect(missing.output).toContain('No config entry named "nobody"');
  });

  it('generates the same file for a named entry as for a full run', async () => {
    const project = createProject({
      'src/common.ts': COMMON,
      'src/user.ts': USER,
      'ts-to-valibot.config.mjs': `export default ${ENTRIES}`,
    });
    await run(project);
    expect(await run(project, '--config', 'user', '--check')).toMatchObject({ exitCode: 0 });
  });

  it('links only schemas that the other entry exports, under their real names', async () => {
    const project = createProject({
      'common.ts': `
        interface Local { l: 1 } export { Local as Renamed };
        export interface Hidden { h: 1 }
        export class Model { m = 1 }
        export interface Tree { t: 1; children?: Tree[] }`,
      'user.ts': `
        import type { Hidden, Model, Renamed, Tree } from './common';
        export interface User extends Tree { r: Renamed; h: Hidden; m: Model; t: 1 }
        export type Part = Pick<Tree, 't'>;
        export interface Uses { tree: Tree }`,
      'ts-to-valibot.config.mjs': `export default [
        { input: 'common.ts', output: 'common.valibot.ts',
          getSchemaName: (name) => name + 'Shape', nameFilter: (name) => name !== 'Hidden' },
        { input: 'user.ts', output: 'user.valibot.ts' },
      ]`,
    });
    const result = await run(project);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.output).not.toContain('ERROR');
    const code = project.read('user.valibot.ts');
    expect(code).toContain('import { LocalShape, TreeShape } from "./common.valibot"');
    expect(code).not.toContain('.entries');
  });

  it.each([
    [`{ input: 'a.ts', output: 'x.ts' }, { input: 'b.ts', output: 'x.ts' }`, 'Several outputs'],
    [`{ input: 'a.ts', output: 'b.ts' }, { input: 'b.ts', output: 'x.ts' }`, 'must be different'],
  ])('never overwrites a source or another output: %s', async (entries, message) => {
    const project = createProject({
      'a.ts': 'export type A = 1;',
      'b.ts': 'export type B = 1;',
      'ts-to-valibot.config.mjs': `export default [${entries}]`,
    });
    const result = await run(project);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(message);
    expect(project.read('b.ts')).toBe('export type B = 1;');
    expect(project.exists('x.ts')).toBe(false);
  });

  it('formats like the project, and warns when Prettier fails', async () => {
    const project = createProject({
      'model.ts': MODEL,
      '.editorconfig': 'root = true\n[*]\nindent_style = space\nindent_size = 6\n',
    });
    await run(project, 'model.ts', 'out.ts');
    expect(project.read('out.ts')).toContain('\n      kind: ');

    const broken = createProject({ 'model.ts': MODEL, '.prettierrc': '{ broken' });
    const result = await run(broken, 'model.ts', 'out.ts');
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('[WARN] Prettier could not format out.ts');
  });

  it('respects config options, and lets flags override them', async () => {
    const project = createProject({
      'model.ts': MODEL,
      'ts-to-valibot.config.mjs': `export default {
        input: 'model.ts', output: 'out.ts',
        useVariant: false, format: false, objectMode: 'looseObject', headerComment: false,
      }`,
    });
    await run(project);
    expect(project.read('out.ts')).toMatch(/^import \* as v from 'valibot';/);
    expect(project.read('out.ts')).toContain('v.union(');
    expect(project.read('out.ts')).toContain('v.looseObject(');

    await run(project, '--object-mode', 'strictObject');
    expect(project.read('out.ts')).toContain('v.strictObject(');
  });

  it('prefers a custom resolveImportPath', async () => {
    const project = createProject({
      'src/common.ts': COMMON,
      'src/user.ts': USER,
      'ts-to-valibot.config.mjs': `export default { input: 'src/user.ts', output: 'src/out.ts',
        resolveImportPath: (path) => path === './common' ? '@schemas/common' : undefined }`,
    });
    expect(await run(project)).toMatchObject({ exitCode: 0 });
    expect(project.read('src/out.ts')).toContain('"@schemas/common"');
  });

  it('continues with the other entries when one fails', async () => {
    const project = createProject({
      'src/user.ts': 'export type A = 1;',
      'ts-to-valibot.config.mjs': `export default ${ENTRIES}`,
    });
    const result = await run(project);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('Input file not found');
    expect(project.exists('out/deep/user.valibot.ts')).toBe(true);
  });

  it.each([
    ['export default undefined', 'must export a config'],
    ['export default [{ input: "a.ts" }]', '(entry 1) must export a config'],
    ['throw new Error("Broken config")', 'Broken config'],
    [
      'export default { input: "a.ts", output: "b.ts", objectMode: "nope" }',
      'Unknown object mode "nope"',
    ],
  ])('rejects the config "%s"', async (config, message) => {
    const project = createProject({ 'ts-to-valibot.config.mjs': config });
    const result = await run(project);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(message);
  });
});

describe('--check', () => {
  it('passes only while the generated files match their source', async () => {
    const project = createProject({
      'model.ts': "import type { B } from './b'; export interface A { b: B }",
      'b.ts': 'export type B = string;',
      'ts-to-valibot.config.mjs': `export default {
        input: 'model.ts', output: 'out.ts', testOutput: 'check.ts',
      }`,
    });
    const missing = await run(project, '--check');
    expect(missing.exitCode).toBe(1);
    expect(missing.output).toContain('out.ts is missing or outdated');
    expect(missing.output).toContain('check.ts is missing or outdated');
    expect(project.exists('out.ts')).toBe(false);

    await run(project);
    const current = await run(project, '--check');
    expect(current).toMatchObject({ exitCode: 0 });
    expect(current.output).toContain('out.ts is up to date');

    const code = project.read('out.ts');
    project.write('out.ts', code.replaceAll('\n', '\r\n'));
    expect(await run(project, '--check')).toMatchObject({ exitCode: 0 });

    project.write('b.ts', 'export type B = number;');
    const outdated = await run(project, '--check');
    expect(outdated.exitCode).toBe(1);
    expect(outdated.output).toContain('out.ts is missing or outdated');
    expect(outdated.output).not.toContain('check.ts');
    expect(project.read('out.ts')).toContain('v.string()');
  });

  it('fails on errors, and rejects --watch', async () => {
    const project = createProject({ 'model.ts': 'export interface A {' });
    const broken = await run(project, 'model.ts', 'out.ts', '--check');
    expect(broken.exitCode).toBe(1);
    expect(broken.output).toContain('out.ts was not checked');

    const watching = await run(project, 'model.ts', 'out.ts', '--check', '--watch');
    expect(watching.exitCode).toBe(1);
    expect(watching.output).toContain('cannot be combined');
  });
});
