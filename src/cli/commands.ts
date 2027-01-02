import fs from 'node:fs';
import path from 'node:path';
import { formatWithPrettier } from '../core/emitter/format';
import { generateLinked } from '../core/generate';
import type { ConfigEntry, LinkedSchema, SchemaLinker } from '../core/types';
import { findConfigFile, findImportedEntry, loadConfig } from './config-loader';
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
  const { entries, allEntries } = await getEntries(input, output, flags, cwd);
  rejectOverlappingFiles(entries, allEntries, cwd);

  // Bad options affect every run, so report them before writing or watching anything
  for (const entry of entries) {
    const { tsconfigPath } = resolveOptions(entry, flags);
    usesNodeResolution(path.resolve(cwd, entry.output), tsconfigPath);
  }

  const dependencies = new Map<ConfigEntry, string[]>();
  const runEntries = async (targets: ConfigEntry[]): Promise<boolean> => {
    let succeeded = true;
    // A single entry still imports the schemas of the others
    const linkSchema = createSchemaLinker(allEntries, flags, cwd);
    for (const entry of targets) {
      try {
        const result = await processEntry(entry, flags, cwd, (...args) =>
          linkSchema(entry, ...args),
        );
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
): Promise<{ entries: ConfigEntry[]; allEntries: ConfigEntry[] }> {
  if (input) {
    if (output) return toSelection([{ input, output }]);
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

  const allEntries = await loadConfig(configPath);
  if (!flags.config || explicitPath) return toSelection(allEntries);

  const named = allEntries.filter(({ name }) => name === flags.config);
  if (named.length === 0) {
    throw new Error(`No config entry named "${flags.config}" in ${configPath}`);
  }
  return { entries: named, allEntries };
}

function toSelection(entries: ConfigEntry[]) {
  return { entries, allEntries: entries };
}

/**
 * Link entries that import each other, so their generated files import each other's schemas.
 * Only schemas that the other entry really exports are linked; other types are converted in place.
 */
function createSchemaLinker(entries: ConfigEntry[], flags: CliFlags, cwd: string) {
  const exportedSchemas = new Map<ConfigEntry, Map<string, Omit<LinkedSchema, 'module'>>>();
  const getExportedSchemas = (entry: ConfigEntry) => {
    const known = exportedSchemas.get(entry);
    if (known) return known;
    const inputPath = path.resolve(cwd, entry.input);
    const { schemas } = generateLinked({
      ...resolveOptions(entry, flags),
      sourceText: fs.existsSync(inputPath) ? fs.readFileSync(inputPath, 'utf8') : '',
      sourceFilePath: inputPath,
      skipValidation: true,
    });
    const exported = new Map(
      schemas
        .filter((schema) => schema.exported)
        .map(({ sourceName, exportName = sourceName, schemaName, isRecursive }) => [
          exportName,
          { schemaName, isRecursive },
        ]),
    );
    exportedSchemas.set(entry, exported);
    return exported;
  };

  return (
    source: ConfigEntry,
    importPath: string,
    fromFile: string,
    importedName: string,
  ): LinkedSchema | undefined => {
    const target = findImportedEntry(entries, cwd, importPath, fromFile);
    const schema = target && getExportedSchemas(target).get(importedName);
    if (!schema) return undefined;
    const outputPath = path.resolve(cwd, source.output);
    const { tsconfigPath } = resolveOptions(source, flags);
    const module = getImportSpecifier(
      outputPath,
      path.resolve(cwd, target.output),
      usesNodeResolution(outputPath, tsconfigPath),
    );
    return { ...schema, module };
  };
}

/** Generated files must never replace a source file or each other. */
function rejectOverlappingFiles(
  entries: ConfigEntry[],
  allEntries: ConfigEntry[],
  cwd: string,
): void {
  const inputs = new Set(allEntries.map(({ input }) => path.resolve(cwd, input)));
  const outputs = new Set<string>();
  for (const entry of entries) {
    for (const file of [entry.output, entry.testOutput]) {
      if (!file) continue;
      const filePath = path.resolve(cwd, file);
      if (inputs.has(filePath)) {
        throw new Error(`Input and output paths must be different files: ${file}`);
      }
      if (outputs.has(filePath)) throw new Error(`Several outputs use the same file: ${file}`);
      outputs.add(filePath);
    }
  }
}

/** Generate one file, and return what it depends on. */
async function processEntry(
  entry: ConfigEntry,
  flags: CliFlags,
  cwd: string,
  linkSchema: SchemaLinker,
): Promise<{ succeeded: boolean; dependencies: string[] }> {
  const start = performance.now();
  const inputPath = path.resolve(cwd, entry.input);
  const outputPath = path.resolve(cwd, entry.output);
  const testPath = entry.testOutput ? path.resolve(cwd, entry.testOutput) : undefined;

  if (!fs.existsSync(inputPath)) throw new Error(`Input file not found: ${inputPath}`);

  const options = resolveOptions(entry, flags);
  const result = generateLinked(
    { ...options, sourceText: fs.readFileSync(inputPath, 'utf8'), sourceFilePath: inputPath },
    linkSchema,
  );

  const format = async (filePath: string, code: string) => {
    if (!options.format) return code;
    return formatWithPrettier(code, filePath, (error) => {
      const file = path.relative(cwd, filePath);
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[WARN] Prettier could not format ${file}: ${reason}`);
    });
  };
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
