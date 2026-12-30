import fs from 'node:fs';
import path from 'node:path';
import { createJiti } from 'jiti';
import type { ConfigEntry, TsToValibotConfig } from '../core/types';

const CONFIG_FILENAMES = [
  'ts-to-valibot.config.ts',
  'ts-to-valibot.config.mts',
  'ts-to-valibot.config.js',
  'ts-to-valibot.config.mjs',
  'ts-to-valibot.config.cjs',
];

export function findConfigFile(cwd: string, explicitPath?: string): string | undefined {
  if (explicitPath) {
    const resolved = path.resolve(cwd, explicitPath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return resolved;
    }
    return undefined;
  }
  for (const name of CONFIG_FILENAMES) {
    const candidate = path.join(cwd, name);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export async function loadConfig(configPath: string): Promise<ConfigEntry[]> {
  const jiti = createJiti(import.meta.url, { interopDefault: true });
  const loaded = await jiti.import<TsToValibotConfig | { default?: TsToValibotConfig }>(configPath);
  const raw =
    loaded && typeof loaded === 'object' && 'default' in loaded && loaded.default !== undefined
      ? loaded.default
      : (loaded as TsToValibotConfig);

  if (!raw) {
    throw new Error(`Config file ${configPath} did not export a default configuration.`);
  }

  return Array.isArray(raw) ? raw : [raw];
}

/**
 * Compute a cross-entry `resolveImportPath` function so batch config entries that
 * import from each other automatically emit relative schema imports.
 */
export function buildCrossEntryResolver(
  entries: ConfigEntry[],
  cwd: string,
): (importPath: string, fromFile: string) => string | undefined {
  const inputToOutput = new Map<string, string>();
  for (const entry of entries) {
    const absInput = normalizeStripExt(path.resolve(cwd, entry.input));
    const absOutput = path.resolve(cwd, entry.output);
    inputToOutput.set(absInput, absOutput);
  }

  return (importPath: string, fromFile: string): string | undefined => {
    if (!importPath.startsWith('.')) return undefined;
    const fromDir = path.dirname(path.resolve(fromFile));
    const targetNoExt = normalizeStripExt(path.resolve(fromDir, importPath));
    const targetOutput = inputToOutput.get(targetNoExt);
    if (!targetOutput) return undefined;

    // Find the generated output directory for `fromFile`
    const fromOutput = inputToOutput.get(normalizeStripExt(path.resolve(fromFile)));
    const outDir = fromOutput ? path.dirname(fromOutput) : fromDir;

    let rel = path.relative(outDir, targetOutput).replace(/\\/g, '/');
    rel = rel.replace(/\.(?:mts|cts|tsx|ts|js|mjs|cjs)$/, '');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    return rel;
  };
}

function normalizeStripExt(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/\.(?:mts|cts|tsx|ts|js|mjs|cjs)$/, '')
    .replace(/\/index$/, '');
}
