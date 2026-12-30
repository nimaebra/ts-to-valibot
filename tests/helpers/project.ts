import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

export interface TestProject {
  directory: string;
  read: (file: string) => string;
  write: (file: string, content: string) => void;
  exists: (file: string) => boolean;
}

/** Create a temporary project that is deleted after the test. */
export function createProject(files: Record<string, string>): TestProject {
  // The real path matters on macOS, where the temp directory is behind a symlink
  const root = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(root, 'ts-to-valibot-'));
  onTestFinished(() =>
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );

  const resolve = (file: string) => path.join(directory, file);
  const project: TestProject = {
    directory,
    read: (file) => fs.readFileSync(resolve(file), 'utf8'),
    write: (file, content) => {
      fs.mkdirSync(path.dirname(resolve(file)), { recursive: true });
      fs.writeFileSync(resolve(file), content);
    },
    exists: (file) => fs.existsSync(resolve(file)),
  };
  for (const [file, content] of Object.entries(files)) project.write(file, content);
  // Lets the temporary project resolve valibot and prettier
  fs.symlinkSync(path.resolve('node_modules'), resolve('node_modules'), 'junction');
  return project;
}
