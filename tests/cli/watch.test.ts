import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../src/cli/main';
import { watchEntries } from '../../src/cli/watch';
import { createProject } from '../helpers/project';

afterEach(() => {
  vi.restoreAllMocks();
});

function waitFor(assertion: () => void): Promise<void> {
  return vi.waitFor(assertion, { timeout: 10_000, interval: 20 });
}

describe('watchEntries', () => {
  it('runs one batch at a time and finishes it before stopping', async () => {
    const log = vi.spyOn(console, 'log').mockReturnValue();
    const project = createProject({ 'a.ts': '1', 'b.ts': '1' });
    const entries = ['a.ts', 'b.ts'].map((input) => ({ input, output: `out/${input}` }));

    const runs: string[][] = [];
    let active = 0;
    let finishRun: () => void = () => undefined;
    const watching = watchEntries(entries, project.directory, async (batch) => {
      active++;
      expect(active).toBe(1);
      runs.push(batch.map(({ input }) => input));
      await new Promise<void>((resolve) => (finishRun = resolve));
      active--;
    });
    await waitFor(() => expect(log).toHaveBeenCalled());

    project.write('a.ts', '2');
    await waitFor(() => expect(runs).toEqual([['a.ts']]));

    // Changes during a run wait for it to finish
    project.write('b.ts', '2');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(runs).toHaveLength(1);
    finishRun();
    await waitFor(() => expect(runs).toEqual([['a.ts'], ['b.ts']]));

    let stopped = false;
    void watching.then(() => (stopped = true));
    process.emit('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stopped).toBe(false);
    finishRun();
    await watching;
  });

  it('keeps reacting after idle periods', async () => {
    const log = vi.spyOn(console, 'log').mockReturnValue();
    const project = createProject({ 'a.ts': '1' });
    const run = vi.fn(() => Promise.resolve());
    const watching = watchEntries([{ input: 'a.ts', output: 'b.ts' }], project.directory, run);
    await waitFor(() => expect(log).toHaveBeenCalled());

    for (const count of [1, 2, 3]) {
      project.write('a.ts', String(count + 1));
      await waitFor(() => expect(run).toHaveBeenCalledTimes(count));
    }
    process.emit('SIGINT');
    await watching;
  });

  it('is started by --watch, which exits with 0 even if the first run failed', async () => {
    const log = vi.spyOn(console, 'log').mockReturnValue();
    vi.spyOn(console, 'error').mockReturnValue();
    const project = createProject({});
    vi.spyOn(process, 'cwd').mockReturnValue(project.directory);
    const running = main(['node', 'cli', 'a.ts', path.join('out', 'a.ts'), '-w', '--no-format']);
    await waitFor(() => expect(log).toHaveBeenCalled());
    process.emit('SIGINT');
    expect(await running).toBe(0);
  });

  it('follows imported files, including new and restored ones, but not outputs', async () => {
    const log = vi.spyOn(console, 'log').mockReturnValue();
    const project = createProject({ 'a.ts': '1', 'b.ts': '1', 'c.ts': '1', 'out.ts': '1' });
    const resolve = (file: string) => path.join(project.directory, file);
    let imported = ['b.ts', 'out.ts'];
    const run = vi.fn(() => Promise.resolve());
    const watching = watchEntries(
      [{ input: 'a.ts', output: 'out.ts' }],
      project.directory,
      run,
      () => imported.map(resolve),
    );
    await waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining('2 file(s)')));

    imported = ['c.ts'];
    project.write('b.ts', '2');
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 300));

    // `b.ts` is no longer imported, and `out.ts` is generated
    project.write('b.ts', '3');
    project.write('out.ts', '2');
    await new Promise((done) => setTimeout(done, 400));
    expect(run).toHaveBeenCalledTimes(1);

    imported = [];
    fs.rmSync(resolve('c.ts'));
    project.write('a.ts', '2');
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await new Promise((done) => setTimeout(done, 300));
    project.write('c.ts', '2');
    await waitFor(() => expect(run).toHaveBeenCalledTimes(3));

    process.emit('SIGINT');
    await watching;
  });
});
