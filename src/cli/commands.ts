import fs from 'node:fs';
import path from 'node:path';
import { formatWithPrettier } from '../core/emitter/format';
import { generate } from '../core/generate';
import type { ConfigEntry } from '../core/types';
import { buildCrossEntryResolver, findConfigFile, loadConfig } from './config-loader';
import { type CliFlags, resolveOptions } from './options';
import { getImportSpecifier, usesNodeResolution } from './paths';
import { reportEntryResult, reportError } from './reporter';
import { watchEntries } from './watch';

/** Run the CLI and return its exit code. */
export async function runCli(
  input: string | undefined,
  output: string | undefined,
  flags: CliFlags,
): Promise<number> {
  if (flags.check && flags.watch) throw new Error('--check and --watch cannot be combined.');
  const cwd = process.cwd();
  const entries = await getEntries(input, output, flags, cwd);

  // Bad options affect every run, so report them before writing or watching anything
  for (const entry of entries) {
    const { tsconfigPath } = resolveOptions(entry, flags);
    usesNodeResolution(path.resolve(cwd, entry.output), tsconfigPath);
  }

  const resolveEntryImport = buildCrossEntryResolver(entries, cwd, (outputPath, entry) =>
    usesNodeResolution(outputPath, resolveOptions(entry, flags).tsconfigPath),
  );
  const dependencies = new Map<ConfigEntry, string[]>();
  const runEntries = async (targets: ConfigEntry[]): Promise<boolean> => {
    let succeeded = true;
    for (const entry of targets) {
      try {
        const result = await processEntry(entry, flags, cwd, resolveEntryImport);
        dependencies.set(entry, result.dependencies);
        succeeded = result.succeeded && succeeded;
      } catch (error) {
        reportError(error);
        succeeded = false;
      }
    }
    return succeeded;
  };

  const succeeded = await runEntries(entries);
  if (flags.watch) {
    await watchEntries(entries, cwd, runEntries, (entry) => dependencies.get(entry) ?? []);
    return 0;
  }
  return succeeded ? 0 : 1;
}

async function getEntries(
  input: string | undefined,
  output: string | undefined,
  flags: CliFlags,
  cwd: string,
): Promise<ConfigEntry[]> {
  if (input) {
    if (output) return [{ input, output }];
    throw new Error(
      'Missing output path. Example: ts-to-valibot src/models.ts src/models.valibot.ts',
    );
  }

  // `--config` accepts a file path, or the name of an entry in the default config file
  const explicitPath = flags.config ? findConfigFile(cwd, flags.config) : undefined;
  if (flags.config && !explicitPath && /[\\/]|\.[cm]?[jt]s$/.test(flags.config)) {
    throw new Error(`Config file not found: ${flags.config}`);
  }
  const configPath = explicitPath ?? findConfigFile(cwd);
  if (!configPath) {
    throw new Error('Pass an input and output path, or create a ts-to-valibot.config.ts file.');
  }

  const entries = await loadConfig(configPath);
  if (!flags.config || explicitPath) return entries;

  const named = entries.filter(({ name }) => name === flags.config);
  if (named.length === 0) {
    throw new Error(`No config entry named "${flags.config}" in ${configPath}`);
  }
  return named;
}

/** Generate one file, and return what it depends on. */
async function processEntry(
  entry: ConfigEntry,
  flags: CliFlags,
  cwd: string,
  resolveEntryImport: (importPath: string, fromFile: string) => string | undefined,
): Promise<{ succeeded: boolean; dependencies: string[] }> {
  const start = performance.now();
  const inputPath = path.resolve(cwd, entry.input);
  const outputPath = path.resolve(cwd, entry.output);
  const testPath = entry.testOutput ? path.resolve(cwd, entry.testOutput) : undefined;

  if (new Set([inputPath, outputPath, testPath]).size < 3) {
    throw new Error(`Input and output paths must be different files: ${entry.input}`);
  }
  if (!fs.existsSync(inputPath)) throw new Error(`Input file not found: ${inputPath}`);

  const options = resolveOptions(entry, flags);
  const result = generate({
    ...options,
    sourceText: fs.readFileSync(inputPath, 'utf8'),
    sourceFilePath: inputPath,
    resolveImportPath: (importPath, fromFile) =>
      entry.resolveImportPath?.(importPath, fromFile) ?? resolveEntryImport(importPath, fromFile),
  });

  const format = (filePath: string, code: string) =>
    options.format ? formatWithPrettier(code, filePath) : code;
  const getSpecifier = (from: string, to: string) =>
    getImportSpecifier(from, to, usesNodeResolution(from, options.tsconfigPath));

  const hasErrors = result.errors.length > 0;
  // Never replace a good file because the source was saved halfway through an edit
  const isSourceBroken = result.errors.some(({ code }) => code.startsWith('INVALID_SOURCE'));
  const isWritten = !hasErrors || (!flags.strict && !isSourceBroken);
  const outdatedFiles: string[] = [];
  if (isWritten) {
    const files = new Map<string, string>();
    const code = result.getValibotSchemasFile(getSpecifier(outputPath, inputPath));
    files.set(outputPath, await format(outputPath, code));
    if (testPath) {
      const testCode = result.getIntegrationTestFile(
        getSpecifier(testPath, inputPath),
        getSpecifier(testPath, outputPath),
      );
      files.set(testPath, await format(testPath, testCode));
    }

    for (const [filePath, content] of files) {
      if (flags.check) {
        if (!hasContent(filePath, content)) outdatedFiles.push(filePath);
        continue;
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content);
    }
  }

  reportEntryResult({
    input: inputPath,
    output: outputPath,
    schemaCount: result.schemas.length,
    warnings: result.warnings,
    errors: result.errors,
    durationMs: Math.round(performance.now() - start),
    isWritten,
    ...(flags.check ? { outdatedFiles } : {}),
    cwd,
  });
  return { succeeded: !hasErrors && outdatedFiles.length === 0, dependencies: result.dependencies };
}

/** Compare a file with its expected content. Git may have changed the line endings. */
function hasContent(filePath: string, expected: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const normalize = (text: string) => text.replaceAll('\r\n', '\n');
  return normalize(fs.readFileSync(filePath, 'utf8')) === normalize(expected);
}
