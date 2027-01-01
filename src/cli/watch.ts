import fs from 'node:fs';
import path from 'node:path';
import { watch } from 'chokidar';
import type { ConfigEntry } from '../core/types';
import { reportError } from './reporter';

const DEBOUNCE_MS = 100;

/** Regenerate entries when their input or a file it imports changes, until the process is asked to stop. */
export async function watchEntries(
  entries: ConfigEntry[],
  cwd: string,
  runEntries: (entries: ConfigEntry[]) => Promise<unknown>,
  getDependencies: (entry: ConfigEntry) => readonly string[] = () => [],
): Promise<void> {
  // Writing a generated file must not start another run
  const outputs = new Set(
    entries
      .flatMap(({ output, testOutput }) => [output, testOutput])
      .filter((file) => file !== undefined)
      .map((file) => path.resolve(cwd, file)),
  );
  const findFiles = () => {
    const files = new Map<string, Set<ConfigEntry>>();
    for (const entry of entries) {
      const imported = getDependencies(entry).filter((file) => !outputs.has(file));
      for (const file of [path.resolve(cwd, entry.input), ...imported]) {
        files.set(file, (files.get(file) ?? new Set()).add(entry));
      }
    }
    return files;
  };
  let entriesByFile = findFiles();
  const pending = new Set<ConfigEntry>();
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<void> | undefined;

  const updateFiles = () => {
    if (watcher.closed) return;
    const files = findFiles();
    for (const [file, fileEntries] of entriesByFile) {
      if (files.has(file)) continue;
      // A deleted file can come back, and its entries still need it then
      if (fs.existsSync(file)) watcher.unwatch(file);
      else files.set(file, fileEntries);
    }
    watcher.add([...files.keys()].filter((file) => !entriesByFile.has(file)));
    entriesByFile = files;
  };

  // One run at a time: changes made during a run are picked up by the same loop
  const processPending = async () => {
    while (pending.size > 0) {
      const batch = [...pending];
      pending.clear();
      await runEntries(batch);
      updateFiles();
    }
  };
  const schedule = (filePath: string) => {
    for (const entry of entriesByFile.get(path.resolve(filePath)) ?? []) pending.add(entry);
    clearTimeout(timer);
    timer = setTimeout(() => {
      activeRun ??= processPending().finally(() => {
        activeRun = undefined;
      });
    }, DEBOUNCE_MS);
  };

  const watcher = watch([...entriesByFile.keys()], { ignoreInitial: true })
    .on('add', schedule)
    .on('change', schedule)
    .on('error', reportError);
  await new Promise<void>((resolve) => watcher.once('ready', () => resolve()));
  console.log(`Watching ${entriesByFile.size} file(s) for changes. Press Ctrl+C to stop.`);

  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
  clearTimeout(timer);
  await watcher.close();
  // Never exit halfway through writing a file
  await activeRun;
}
