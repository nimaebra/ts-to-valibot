import fs from 'node:fs';
import path from 'node:path';
import { formatWithPrettier } from '../core/emitter/format';
import { generate } from '../core/generate';
import type {
  ConfigEntry,
  EnumStrategy,
  ImportStyle,
  MetadataMode,
  ObjectMode,
} from '../core/types';
import { buildCrossEntryResolver, findConfigFile, loadConfig } from './config-loader';
import { reportEntryResult } from './reporter';

export interface CliFlags {
  all?: boolean;
  config?: string;
  importStyle?: ImportStyle;
  objectMode?: ObjectMode;
  enumStrategy?: EnumStrategy;
  metadata?: MetadataMode;
  variant?: boolean; // cac converts --no-variant to variant: false
  keepComments?: boolean;
  skipValidation?: boolean;
  strict?: boolean;
  watch?: boolean;
  format?: boolean; // cac converts --no-format to format: false
  tsconfig?: string;
}

export async function runCli(
  input: string | undefined,
  output: string | undefined,
  flags: CliFlags,
): Promise<number> {
  const cwd = process.cwd();
  let entries: ConfigEntry[] = [];
  let configPath: string | undefined;

  if (input && output) {
    entries = [
      {
        input,
        output,
      },
    ];
  } else if (input && !output) {
    console.error(
      'Error: Please specify an output path, e.g. ts-to-valibot src/models.ts src/models.valibot.ts',
    );
    return 1;
  } else {
    // Config mode: --config can be a file path OR a named entry inside default config
    const explicitConfigPath = findConfigFile(cwd, flags.config);
    configPath = explicitConfigPath ?? findConfigFile(cwd);

    if (!configPath) {
      console.error(
        'Error: No input/output specified and no ts-to-valibot.config.{ts,js,mjs} found.',
      );
      return 1;
    }

    const loadedEntries = await loadConfig(configPath);
    if (flags.config && !explicitConfigPath) {
      // Treat `--config <name>` as entry name filter
      entries = loadedEntries.filter((e) => e.name === flags.config);
      if (entries.length === 0) {
        console.error(`Error: No config entry named "${flags.config}" found in ${configPath}.`);
        return 1;
      }
    } else {
      entries = loadedEntries;
    }
  }

  const autoResolver = buildCrossEntryResolver(entries, cwd);

  const runOnce = async (targetEntries: ConfigEntry[]): Promise<boolean> => {
    let hasError = false;
    for (const entry of targetEntries) {
      const ok = await processEntry(entry, flags, cwd, autoResolver);
      if (!ok) hasError = true;
    }
    return hasError;
  };

  const hasError = await runOnce(entries);

  if (flags.watch) {
    const chokidar = await import('chokidar');
    const watchTargets = entries.map((e) => path.resolve(cwd, e.input));
    const entryByInput = new Map(entries.map((e) => [path.resolve(cwd, e.input), e]));

    console.log(`Watching ${watchTargets.length} file(s) for changes...`);
    const watcher = chokidar.watch(watchTargets, { ignoreInitial: true });

    let timer: NodeJS.Timeout | undefined;
    const pending = new Set<string>();

    const trigger = (filePath: string) => {
      pending.add(path.resolve(filePath));
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        const changed = Array.from(pending);
        pending.clear();
        const toRun = changed
          .map((f) => entryByInput.get(f))
          .filter((e): e is ConfigEntry => e !== undefined);
        if (toRun.length > 0) {
          await runOnce(toRun);
        }
      }, 100);
    };

    watcher.on('change', trigger);
    watcher.on('add', trigger);

    // Keep process alive until terminated
    await new Promise<void>(() => {
      process.on('SIGINT', async () => {
        await watcher.close();
        process.exit(0);
      });
    });
  }

  return hasError ? 1 : 0;
}

async function processEntry(
  entry: ConfigEntry,
  flags: CliFlags,
  cwd: string,
  autoResolver: (importPath: string, fromFile: string) => string | undefined,
): Promise<boolean> {
  const start = Date.now();
  const absInput = path.resolve(cwd, entry.input);
  const absOutput = path.resolve(cwd, entry.output);

  if (!fs.existsSync(absInput)) {
    console.error(`Error: Input file not found: ${absInput}`);
    return false;
  }

  const sourceText = fs.readFileSync(absInput, 'utf8');
  const shouldFormat = flags.format ?? entry.format ?? true;

  const userResolver = entry.resolveImportPath;
  const resolveImportPath = (importPath: string, fromFile: string): string | undefined => {
    const custom = userResolver?.(importPath, fromFile);
    if (custom !== undefined) return custom;
    return autoResolver(importPath, fromFile);
  };

  const result = generate({
    ...entry,
    sourceText,
    sourceFilePath: absInput,
    tsconfigPath: flags.tsconfig ?? entry.tsconfigPath,
    resolveImportPath,
    includeNonExported: flags.all ?? entry.includeNonExported ?? false,
    importStyle: flags.importStyle ?? entry.importStyle ?? 'namespace',
    objectMode: flags.objectMode ?? entry.objectMode ?? 'object',
    enumStrategy: flags.enumStrategy ?? entry.enumStrategy ?? 'enum',
    metadataMode: flags.metadata ?? entry.metadataMode ?? 'actions',
    useVariant: flags.variant ?? entry.useVariant ?? true,
    keepComments: flags.keepComments ?? entry.keepComments ?? false,
    skipValidation: flags.skipValidation ?? entry.skipValidation ?? false,
    unsupportedFallback: flags.strict ? 'error' : (entry.unsupportedFallback ?? 'unknown'),
  });

  const sourceImportPath = computeRelativeImport(absOutput, absInput);
  let schemaCode = result.getValibotSchemasFile(sourceImportPath);
  if (shouldFormat) {
    schemaCode = await formatWithPrettier(schemaCode, absOutput);
  }

  const hasErrors = result.errors.length > 0;
  if (!hasErrors || !flags.strict) {
    fs.mkdirSync(path.dirname(absOutput), { recursive: true });
    fs.writeFileSync(absOutput, schemaCode, 'utf8');

    if (entry.testOutput) {
      const absTestOutput = path.resolve(cwd, entry.testOutput);
      const testSourceImport = computeRelativeImport(absTestOutput, absInput);
      const testSchemaImport = computeRelativeImport(absTestOutput, absOutput);
      let testCode = result.getIntegrationTestFile(testSourceImport, testSchemaImport);
      if (shouldFormat) {
        testCode = await formatWithPrettier(testCode, absTestOutput);
      }
      fs.mkdirSync(path.dirname(absTestOutput), { recursive: true });
      fs.writeFileSync(absTestOutput, testCode, 'utf8');
    }
  }

  reportEntryResult({
    input: absInput,
    output: absOutput,
    schemaCount: result.schemas.length,
    warnings: result.warnings,
    errors: result.errors,
    durationMs: Date.now() - start,
    cwd,
  });

  return !hasErrors;
}

function computeRelativeImport(fromFile: string, toFile: string): string {
  const fromDir = path.dirname(fromFile);
  let rel = path.relative(fromDir, toFile).replace(/\\/g, '/');
  rel = rel.replace(/\.(?:mts|cts|tsx|ts)$/, '');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}
