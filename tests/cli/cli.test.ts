import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(process.cwd(), 'dist/cli.js');

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-to-valibot-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('CLI integration', () => {
  it('prints help with exit code 0', async () => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, '--help']);
    expect(stdout).toContain('ts-to-valibot');
    expect(stdout).toContain('--import-style');
    expect(stdout).toContain('--watch');
  });

  it('generates schema file in single-file mode', async () => {
    const dir = makeTempDir();
    const input = path.join(dir, 'models.ts');
    const output = path.join(dir, 'models.valibot.ts');

    fs.writeFileSync(
      input,
      'export interface Product {\n  id: string;\n  /** @minimum 0 */\n  price: number;\n}\n',
      'utf8',
    );

    const { stdout } = await execFileAsync(
      process.execPath,
      [CLI_PATH, input, output, '--import-style', 'named', '--skip-validation'],
      { cwd: dir },
    );

    expect(stdout).toContain('generated 1 schema(s)');
    const content = fs.readFileSync(output, 'utf8');
    expect(content).toMatch(/from ['"]valibot['"]/);
    expect(content).toContain('export const productSchema =');
    expect(content).toContain('minValue(0)');
  });

  it('runs batch config mode with automatic cross-file schema linking', async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, 'src/types'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src/types/common.ts'),
      'export interface Address {\n  city: string;\n  zip: string;\n}\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'src/types/user.ts'),
      `import type { Address } from './common';\nexport interface User {\n  name: string;\n  address: Address;\n}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'ts-to-valibot.config.mjs'),
      `export default [\n  { name: 'common', input: 'src/types/common.ts', output: 'src/schemas/common.valibot.ts', skipValidation: true },\n  { name: 'user', input: 'src/types/user.ts', output: 'src/schemas/user.valibot.ts', skipValidation: true },\n];\n`,
      'utf8',
    );

    await execFileAsync(process.execPath, [CLI_PATH], { cwd: dir });

    const commonOut = fs.readFileSync(path.join(dir, 'src/schemas/common.valibot.ts'), 'utf8');
    const userOut = fs.readFileSync(path.join(dir, 'src/schemas/user.valibot.ts'), 'utf8');

    expect(commonOut).toContain('export const addressSchema =');
    expect(userOut).toMatch(/import \{ addressSchema \} from ['"]\.\/common\.valibot['"];/);
    expect(userOut).toContain('address: addressSchema,');
  });

  it('exits non-zero under --strict when encountering unsupported constructs', async () => {
    const dir = makeTempDir();
    const input = path.join(dir, 'bad.ts');
    const output = path.join(dir, 'bad.valibot.ts');

    fs.writeFileSync(input, `export type Mapped = { [K in 'a' | 'b']: number };\n`, 'utf8');

    let failed = false;
    try {
      await execFileAsync(
        process.execPath,
        [CLI_PATH, input, output, '--strict', '--skip-validation'],
        {
          cwd: dir,
        },
      );
    } catch (err: any) {
      failed = err.code !== 0;
    }
    expect(failed).toBe(true);
  });
});
