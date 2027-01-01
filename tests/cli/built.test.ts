import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createProject } from '../helpers/project';

// These tests need the real executable, so `pnpm test` builds it first
const CLI_PATH = path.resolve('dist/cli.js');
const execFileAsync = promisify(execFile);

function startWatching(directory: string, ...args: string[]) {
  const child = spawn(process.execPath, [CLI_PATH, ...args, '--watch'], { cwd: directory });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
  // Windows can't delete the project directory while the process is still using it
  onTestFinished(async () => {
    child.kill('SIGKILL');
    await exited;
  });

  const waitFor = (assertion: () => void) =>
    vi.waitFor(assertion, { timeout: 15_000, interval: 50 });
  return { child, exited, waitFor, getOutput: () => output };
}

describe('built CLI', () => {
  it('lets a config import defineConfig without ts-to-valibot being installed', async () => {
    const project = createProject({
      'model.ts': 'export type A = 1;',
      'ts-to-valibot.config.ts': `import { defineConfig } from 'ts-to-valibot';
        export default defineConfig({ input: 'model.ts', output: 'out.ts' });`,
    });
    await execFileAsync(process.execPath, [CLI_PATH], { cwd: project.directory });
    expect(project.read('out.ts')).toContain('aSchema');
  });

  it('exits with an error code and without a stack trace', async () => {
    const { directory } = createProject({});
    const run = execFileAsync(process.execPath, [CLI_PATH, '--nope', 'a', 'b'], { cwd: directory });
    await expect(run).rejects.toMatchObject({
      code: 1,
      stderr: 'Error: Unknown option `--nope`\n',
    });
  });

  it('regenerates in watch mode, survives errors, and stops cleanly', async () => {
    const project = createProject({ 'model.ts': 'export type A = 1;' });
    const { child, exited, waitFor, getOutput } = startWatching(
      project.directory,
      'model.ts',
      'out.ts',
      '--no-format',
    );
    await waitFor(() => expect(getOutput()).toContain('Watching 1 file(s)'));
    expect(project.read('out.ts')).toContain('aSchema');

    project.write('model.ts', 'export interface B { b: ');
    await waitFor(() =>
      expect(getOutput()).toContain('[ERROR] INVALID_SOURCE_TS1005 (model.ts:1:'),
    );
    await waitFor(() => expect(getOutput()).toContain('out.ts was not written'));
    expect(project.read('out.ts')).toContain('aSchema');

    project.write('model.ts', 'export type C = 1;');
    await waitFor(() => expect(project.read('out.ts')).toContain('cSchema'));
    project.write('model.ts', 'export type D = 1;');
    await waitFor(() => expect(project.read('out.ts')).toContain('dSchema'));

    // Windows has no signals; there, kill() always ends the process immediately
    child.kill('SIGTERM');
    const exitCode = await exited;
    expect(exitCode).toBe(process.platform === 'win32' ? null : 0);
  });

  it('starts watching when the input file does not exist yet', async () => {
    const project = createProject({});
    const { waitFor, getOutput } = startWatching(project.directory, 'model.ts', 'out.ts');
    await waitFor(() => expect(getOutput()).toContain('Watching 1 file(s)'));
    expect(getOutput()).toContain('Input file not found');

    project.write('model.ts', 'export type A = 1;');
    await waitFor(() => expect(project.exists('out.ts')).toBe(true));
  });

  it('regenerates when an imported type changes', async () => {
    const project = createProject({
      'model.ts': "import type { B } from './b'; export interface A { b: B }",
      'b.ts': "import type { C } from './c'; export type B = C;",
      'c.ts': 'export type C = string;',
    });
    const { waitFor, getOutput } = startWatching(project.directory, 'model.ts', 'out.ts');
    await waitFor(() => expect(getOutput()).toContain('Watching 3 file(s)'));
    expect(project.read('out.ts')).toContain('b: v.string()');

    project.write('c.ts', 'export type C = number;');
    await waitFor(() => expect(project.read('out.ts')).toContain('b: v.number()'));
  });
});
