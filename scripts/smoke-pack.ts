/**
 * Install the packed package in an empty project and use it like a consumer would:
 * ESM, CommonJS, type declarations, the CLI, and a config file.
 *
 *   pnpm smoke:pack --typescript 5.8.2 --valibot 1.0.0
 *   pnpm smoke:pack --package ts-to-valibot@latest    (test a published version)
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({
  options: {
    typescript: { type: 'string', default: '^6' },
    valibot: { type: 'string', default: '^1' },
    package: { type: 'string' },
    'skip-build': { type: 'boolean', default: false },
  },
});

const root = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'ts-to-valibot-smoke-'));

function run(command: string, args: string[], cwd = directory): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    // npm is a .cmd file on Windows
    shell: process.platform === 'win32' && command === 'npm',
  });
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function packLocalPackage(): string {
  if (!options['skip-build']) run('npm', ['run', 'build'], root);
  const args = ['pack', '--json', '--ignore-scripts', '--pack-destination', directory];
  const [packed] = JSON.parse(run('npm', args, root)) as [
    { filename: string; files: { path: string }[] },
  ];

  const files = packed.files.map(({ path }) => path).sort();
  const expected = [
    'LICENSE',
    'README.md',
    'dist/cli.js',
    'dist/index.cjs',
    'dist/index.d.cts',
    'dist/index.d.ts',
    'dist/index.js',
    'package.json',
  ];
  assert(
    JSON.stringify(files) === JSON.stringify(expected),
    `Unexpected package content:\n${files.join('\n')}`,
  );
  return join(directory, packed.filename);
}

const FILES = {
  'package.json': '{ "name": "consumer", "private": true, "type": "module" }',
  'tsconfig.json': JSON.stringify({
    compilerOptions: { module: 'NodeNext', target: 'ES2022', strict: true, noEmit: true },
    files: [
      'consumer.mts',
      'consumer.cts',
      'out/order.valibot.ts',
      'out/order.check.ts',
      'out/module.valibot.mts',
    ],
  }),
  'user.ts': `export interface User {
    /** @minLength 2 */
    name: string;
    friend?: User;
  }`,
  'order.ts': `import type { User } from './user.js';
  export interface Order {
    id: bigint;
    user: User;
    /** @default 1 */
    quantity?: number;
    /** @minItems 1 */
    tags: ReadonlySet<\`tag-\${string}\`>;
    event: Paid | Sent;
  }
  /** Documented */
  export interface Paid { readonly type: 'paid' | 'refunded'; /** @format bic */ bank: string }
  /** Documented */
  export interface Sent { readonly type: 'sent' }`,
  'module.mts': `export interface Module { readonly tags: string[]; parent?: Module }`,
  'ts-to-valibot.config.ts': `import { defineConfig } from 'ts-to-valibot';
  export default defineConfig([
    { input: 'user.ts', output: 'out/user.valibot.ts' },
    { input: 'order.ts', output: 'out/order.valibot.ts', testOutput: 'out/order.check.ts' },
    { input: 'module.mts', output: 'out/module.valibot.mts' },
  ]);`,
  'esm.mjs': `import * as api from 'ts-to-valibot';
  const { errors, schemas } = api.generate({ sourceText: 'export type A = string;' });
  if (errors.length > 0 || schemas[0].schemaName !== 'aSchema') throw new Error('ESM failed');
  console.log(Object.keys(api).sort().join());`,
  'cjs.cjs': `const api = require('ts-to-valibot');
  const { errors, schemas } = api.generate({ sourceText: 'export type A = string;' });
  if (errors.length > 0 || schemas[0].schemaName !== 'aSchema') throw new Error('CJS failed');
  console.log(Object.keys(api).sort().join());`,
  'consumer.mts': `import { type GenerateResult, defineConfig, generate } from 'ts-to-valibot';
  export const result: GenerateResult = generate({ sourceText: '' });
  export default defineConfig({ input: 'a.ts', output: 'b.ts' });`,
  'consumer.cts': `import api = require('ts-to-valibot');
  export const result: api.GenerateResult = api.generate({ sourceText: '' });`,
};

try {
  const packageSpec = options.package ?? packLocalPackage();
  for (const [file, content] of Object.entries(FILES)) {
    writeFileSync(join(directory, file), content);
  }
  run('npm', [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--package-lock=false',
    packageSpec,
    `typescript@${options.typescript}`,
    `valibot@${options.valibot}`,
  ]);

  const esm = run(process.execPath, ['esm.mjs']);
  const cjs = run(process.execPath, ['cjs.cjs']);
  assert(esm === cjs, `ESM and CommonJS export different names: ${esm} / ${cjs}`);

  const cli = join(directory, 'node_modules/ts-to-valibot/dist/cli.js');
  const output = run(process.execPath, [cli, '--strict']);
  assert(output.match(/generated/g)?.length === 3, `Unexpected CLI output:\n${output}`);
  const order = readFileSync(join(directory, 'out/order.valibot.ts'), 'utf8');
  assert(order.includes("from './user.valibot.js'"), `Missing schema import:\n${order}`);

  assert(order.includes("v.variant('type'"), `Missing variant:\n${order}`);
  run(process.execPath, [cli, '--strict', '--check']);

  run(process.execPath, [join(directory, 'node_modules/typescript/bin/tsc'), '-p', '.']);
  console.log(
    `Smoke test passed: ${options.package ?? 'local package'}, ` +
      `TypeScript ${options.typescript}, Valibot ${options.valibot}`,
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
