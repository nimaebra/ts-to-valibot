import path from 'node:path';
import { watch } from 'chokidar';
import type { ConfigEntry } from '../core/types';
import { reportError } from './reporter';

const DEBOUNCE_MS = 100;

/** Regenerate entries when their input changes, until the process is asked to stop. */
export async function watchEntries(
  entries: ConfigEntry[],
  cwd: string,
  runEntries: (entries: ConfigEntry[]) => Promise<unknown>,
): Promise<void> {
  const entriesByInput = Map.groupBy(entries, ({ input }) => path.resolve(cwd, input));
  const pending = new Set<ConfigEntry>();
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<void> | undefined;

  // One run at a time: changes made during a run are picked up by the same loop
  const processPending = async () => {
    while (pending.size > 0) {
      const batch = [...pending];
      pending.clear();
      await runEntries(batch);
    }
  };
  const schedule = (filePath: string) => {
    for (const entry of entriesByInput.get(path.resolve(filePath)) ?? []) pending.add(entry);
    clearTimeout(timer);
    timer = setTimeout(() => {
      activeRun ??= processPending().finally(() => {
        activeRun = undefined;
      });
    }, DEBOUNCE_MS);
  };

  const watcher = watch([...entriesByInput.keys()], { ignoreInitial: true })
    .on('add', schedule)
    .on('change', schedule)
    .on('error', reportError);
  await new Promise<void>((resolve) => watcher.once('ready', () => resolve()));
  console.log(`Watching ${entriesByInput.size} file(s) for changes. Press Ctrl+C to stop.`);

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
