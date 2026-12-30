import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import type { ConfigEntry, TsToValibotConfig } from '../core/types';
import { getImportSpecifier, getModuleKey } from './paths';

const CONFIG_FILENAMES = ['ts', 'mts', 'js', 'mjs', 'cjs'].map(
  (extension) => `ts-to-valibot.config.${extension}`,
);

/** Find an explicitly named config file, or the default one in `cwd`. */
export function findConfigFile(cwd: string, explicitPath?: string): string | undefined {
  const candidates = explicitPath ? [explicitPath] : CONFIG_FILENAMES;
  return candidates
    .map((candidate) => path.resolve(cwd, candidate))
    .find((candidate) => fs.statSync(candidate, { throwIfNoEntry: false })?.isFile());
}

export async function loadConfig(configPath: string): Promise<ConfigEntry[]> {
  // Lets a config import `defineConfig` when the CLI runs through npx without being installed
  const packageEntry = fileURLToPath(new URL('index.js', import.meta.url));
  const jiti = createJiti(import.meta.url, {
    moduleCache: false,
    ...(fs.existsSync(packageEntry) ? { alias: { 'ts-to-valibot': packageEntry } } : {}),
  });

  const config = await jiti.import<TsToValibotConfig | undefined>(configPath, { default: true });
  const entries = Array.isArray(config) ? config : [config];

  for (const [index, entry] of entries.entries()) {
    if (typeof entry?.input !== 'string' || typeof entry.output !== 'string') {
      const position = Array.isArray(config) ? ` (entry ${index + 1})` : '';
      throw new Error(
        `${configPath}${position} must export a config with "input" and "output" paths.`,
      );
    }
  }
  return entries as ConfigEntry[];
}

/**
 * Create a `resolveImportPath` function that links config entries importing each other,
 * so the generated files import each other's schemas.
 */
export function buildCrossEntryResolver(
  entries: ConfigEntry[],
  cwd: string,
  usesExplicitExtensions: (outputPath: string, entry: ConfigEntry) => boolean = () => false,
): (importPath: string, fromFile: string) => string | undefined {
  const entriesByInput = new Map(
    entries.map((entry) => [getModuleKey(path.resolve(cwd, entry.input)), entry]),
  );

  return (importPath, fromFile) => {
    if (!importPath.startsWith('.')) return undefined;
    const importedFile = path.resolve(path.dirname(fromFile), importPath);
    const target = entriesByInput.get(getModuleKey(importedFile));
    const source = entriesByInput.get(getModuleKey(path.resolve(fromFile)));
    if (!target || !source) return undefined;

    const sourceOutput = path.resolve(cwd, source.output);
    return getImportSpecifier(
      sourceOutput,
      path.resolve(cwd, target.output),
      usesExplicitExtensions(sourceOutput, source),
    );
  };
}
