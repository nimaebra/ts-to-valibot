import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export interface ProgramContext {
  program: ts.Program;
  checker: ts.TypeChecker;
  sourceFile: ts.SourceFile;
  compilerOptions: ts.CompilerOptions;
  exactOptionalPropertyTypes: boolean;
}

const DEFAULT_COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  isolatedModules: true,
};

export function loadCompilerOptions(
  sourceFilePath?: string,
  tsconfigPath?: string,
): ts.CompilerOptions {
  let configPath: string | undefined;
  if (tsconfigPath) {
    const resolved = path.resolve(tsconfigPath);
    if (fs.existsSync(resolved)) configPath = resolved;
  } else if (sourceFilePath) {
    const dir = path.dirname(path.resolve(sourceFilePath));
    configPath = ts.findConfigFile(dir, ts.sys.fileExists, 'tsconfig.json');
  }

  if (!configPath) {
    return { ...DEFAULT_COMPILER_OPTIONS };
  }

  const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
  if (readResult.error || !readResult.config) {
    return { ...DEFAULT_COMPILER_OPTIONS };
  }

  const parsed = ts.parseJsonConfigFileContent(readResult.config, ts.sys, path.dirname(configPath));

  return {
    ...DEFAULT_COMPILER_OPTIONS,
    ...parsed.options,
    noEmit: true,
    skipLibCheck: true,
  };
}

export function createVirtualProgram(options: {
  sourceText: string;
  sourceFilePath?: string;
  tsconfigPath?: string;
  extraFiles?: Map<string, string>;
  exactOptionalPropertyTypesOverride?: boolean;
}): ProgramContext {
  const virtualFilePath = options.sourceFilePath
    ? path.resolve(options.sourceFilePath)
    : path.resolve(process.cwd(), '__virtual__.ts');

  const compilerOptions = loadCompilerOptions(options.sourceFilePath, options.tsconfigPath);
  if (options.exactOptionalPropertyTypesOverride !== undefined) {
    compilerOptions.exactOptionalPropertyTypes = options.exactOptionalPropertyTypesOverride;
  }

  const virtualFiles = new Map<string, string>();
  virtualFiles.set(normalizePath(virtualFilePath), options.sourceText);
  if (options.extraFiles) {
    for (const [filePath, content] of options.extraFiles.entries()) {
      virtualFiles.set(normalizePath(path.resolve(filePath)), content);
    }
  }

  const baseHost = ts.createCompilerHost(compilerOptions, true);
  const host: ts.CompilerHost = {
    ...baseHost,
    fileExists: (fileName) => {
      if (virtualFiles.has(normalizePath(fileName))) return true;
      return baseHost.fileExists(fileName);
    },
    readFile: (fileName) => {
      const virtual = virtualFiles.get(normalizePath(fileName));
      if (virtual !== undefined) return virtual;
      return baseHost.readFile(fileName);
    },
    getSourceFile: (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
      const virtual = virtualFiles.get(normalizePath(fileName));
      if (virtual !== undefined) {
        return ts.createSourceFile(fileName, virtual, languageVersion, true);
      }
      return baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
    },
  };

  const rootNames = [
    virtualFilePath,
    ...(options.extraFiles
      ? Array.from(options.extraFiles.keys()).map((f) => path.resolve(f))
      : []),
  ];
  const program = ts.createProgram(rootNames, compilerOptions, host);
  const sourceFile = program.getSourceFile(virtualFilePath);
  if (!sourceFile) {
    throw new Error(`Failed to create SourceFile for ${virtualFilePath}`);
  }

  return {
    program,
    checker: program.getTypeChecker(),
    sourceFile,
    compilerOptions,
    exactOptionalPropertyTypes: Boolean(compilerOptions.exactOptionalPropertyTypes),
  };
}

function normalizePath(p: string): string {
  return path.resolve(p).replace(/\\/g, '/');
}
