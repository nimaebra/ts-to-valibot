import path from 'node:path';
import ts from 'typescript';
import { createDiagnostic } from './diagnostics';
import type { Diagnostic } from './types';

export interface ProgramContext {
  program: ts.Program;
  checker: ts.TypeChecker;
  sourceFile: ts.SourceFile;
  exactOptionalPropertyTypes: boolean;
  /** True for files that declare globals: TypeScript's libs and @types/node */
  isGlobalTypesFile: (file: ts.SourceFile) => boolean;
}

/** Options the generator depends on, whatever the project's own tsconfig says. */
const REQUIRED_COMPILER_OPTIONS: ts.CompilerOptions = {
  // Valibot's inferred types are only correct in strict mode
  strict: true,
  strictNullChecks: true,
  strictFunctionTypes: true,
  noImplicitAny: true,
  // Resolve extensionless imports between the virtual files
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  // The source file may be a `.tsx` file, or outside of the project's own folders
  jsx: ts.JsxEmit.Preserve,
  rootDir: undefined,
  noLib: false,
  // Rejects ES module syntax in CommonJS packages, such as installed declaration files
  verbatimModuleSyntax: false,
  skipLibCheck: true,
  noUnusedLocals: false,
  noUnusedParameters: false,
  composite: false,
  incremental: false,
  declaration: false,
  declarationMap: false,
  emitDeclarationOnly: false,
  isolatedDeclarations: false,
};

/** Find and parse the tsconfig that applies to a source file. */
export function loadProjectOptions(
  sourceFilePath?: string,
  tsconfigPath?: string,
): ts.CompilerOptions {
  let configPath: string | undefined;
  if (tsconfigPath) {
    configPath = path.resolve(tsconfigPath);
    if (!ts.sys.fileExists(configPath)) {
      throw new Error(`tsconfig file not found: ${configPath}`);
    }
  } else if (sourceFilePath) {
    const directory = path.dirname(path.resolve(sourceFilePath));
    configPath = ts.findConfigFile(directory, (file) => ts.sys.fileExists(file));
  }

  const defaults: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022 };
  if (!configPath) return defaults;
  // TypeScript fails on backslashes when it reports a problem in the file
  configPath = normalizePath(configPath);

  const result = ts.readConfigFile(configPath, (file) => ts.sys.readFile(file));
  if (result.error) {
    const message = ts.flattenDiagnosticMessageText(result.error.messageText, '\n');
    throw new Error(`Could not read ${configPath}: ${message}`);
  }
  // File patterns don't matter here, so skip scanning the project for them
  const host: ts.ParseConfigHost = { ...ts.sys, readDirectory: () => [] };
  const parsed = ts.parseJsonConfigFileContent(result.config, host, path.dirname(configPath));
  return { ...defaults, ...parsed.options };
}

export function loadCompilerOptions(
  sourceFilePath?: string,
  tsconfigPath?: string,
): ts.CompilerOptions {
  return { ...loadProjectOptions(sourceFilePath, tsconfigPath), ...REQUIRED_COMPILER_OPTIONS };
}

/**
 * Parsed library and dependency files, shared between programs because parsing them takes
 * most of the time. Bound syntax trees depend on the compiler options, so those are in the key.
 */
const dependencyFiles = new Map<string, ts.SourceFile>();

/** Create a program in which some files only exist in memory. */
export function createInMemoryProgram(
  files: Map<string, string>,
  compilerOptions: ts.CompilerOptions,
): ts.Program {
  const virtualFiles = new Map(
    [...files].map(([fileName, content]) => [normalizePath(fileName), content]),
  );
  const baseHost = ts.createCompilerHost(compilerOptions, true);
  const optionsKey = JSON.stringify(compilerOptions);
  const libraryDirectory = normalizePath(path.dirname(ts.getDefaultLibFilePath(compilerOptions)));

  const getRealSourceFile: ts.CompilerHost['getSourceFile'] = (fileName, version, ...rest) => {
    const filePath = normalizePath(fileName);
    const isDependency =
      filePath.startsWith(`${libraryDirectory}/`) || filePath.includes('/node_modules/');
    if (!isDependency) return baseHost.getSourceFile(fileName, version, ...rest);

    const key = `${filePath}\0${JSON.stringify(version)}\0${optionsKey}`;
    const file = dependencyFiles.get(key) ?? baseHost.getSourceFile(fileName, version, ...rest);
    if (file) dependencyFiles.set(key, file);
    return file;
  };

  const host: ts.CompilerHost = {
    ...baseHost,
    fileExists: (fileName) =>
      virtualFiles.has(normalizePath(fileName)) || baseHost.fileExists(fileName),
    readFile: (fileName) =>
      virtualFiles.get(normalizePath(fileName)) ?? baseHost.readFile(fileName),
    getSourceFile: (fileName, languageVersion, ...rest) => {
      const content = virtualFiles.get(normalizePath(fileName));
      return content === undefined
        ? getRealSourceFile(fileName, languageVersion, ...rest)
        : ts.createSourceFile(fileName, content, languageVersion, true);
    },
  };
  return ts.createProgram([...files.keys()], compilerOptions, host);
}

export function getSourcePath(sourceFilePath?: string): string {
  return path.resolve(sourceFilePath ?? '__ts2v_source__.ts');
}

export function createSourceProgram(options: {
  sourceText: string;
  sourceFilePath?: string | undefined;
  tsconfigPath?: string | undefined;
  exactOptionalPropertyTypes?: boolean | undefined;
}): ProgramContext {
  const compilerOptions = loadCompilerOptions(options.sourceFilePath, options.tsconfigPath);
  if (options.exactOptionalPropertyTypes !== undefined) {
    compilerOptions.exactOptionalPropertyTypes = options.exactOptionalPropertyTypes;
  }

  const sourcePath = getSourcePath(options.sourceFilePath);
  const program = createInMemoryProgram(
    new Map([[sourcePath, options.sourceText]]),
    compilerOptions,
  );
  const sourceFile = program.getSourceFile(sourcePath);
  if (!sourceFile) throw new Error(`Could not load ${sourcePath} as a TypeScript file.`);

  return {
    program,
    checker: program.getTypeChecker(),
    sourceFile,
    exactOptionalPropertyTypes: Boolean(compilerOptions.exactOptionalPropertyTypes),
    isGlobalTypesFile: (file) =>
      program.isSourceFileDefaultLibrary(file) || file.fileName.includes('/@types/node/'),
  };
}

/** List the files the source file imports, without libraries and installed packages. */
export function getDependencies({ program, sourceFile }: ProgramContext): string[] {
  return program
    .getSourceFiles()
    .filter(
      (file) =>
        file !== sourceFile &&
        !program.isSourceFileDefaultLibrary(file) &&
        !file.fileName.includes('/node_modules/'),
    )
    .map((file) => path.resolve(file.fileName));
}

/** Report syntax errors in the source file, which would otherwise lead to missing schemas. */
export function getSourceErrors({ program, sourceFile }: ProgramContext): Diagnostic[] {
  return program.getSyntacticDiagnostics(sourceFile).map(({ code, messageText, start }) => {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(start);
    return createDiagnostic(
      'error',
      `INVALID_SOURCE_TS${code}`,
      ts.flattenDiagnosticMessageText(messageText, '\n'),
      { file: sourceFile.fileName, line: line + 1, column: character + 1 },
    );
  });
}

/** Import specifier of the source file for the in-memory files next to it. */
export function getVirtualSpecifier(sourceFilePath?: string): string {
  const fileName = path.basename(getSourcePath(sourceFilePath));
  // Only `.ts` files are found without an extension in every case
  const kind = /\.([cm]ts|tsx)$/.exec(fileName)?.[1];
  const extension = kind ? `.${kind.replace('ts', 'js')}` : '';
  return `./${stripExtension(fileName)}${extension}`;
}

/** File name without its TypeScript extension, as used in import paths. */
export function stripExtension(filePath: string): string {
  return filePath.replace(/(?:\.d)?\.[cm]?tsx?$/, '');
}

function normalizePath(filePath: string): string {
  return path.resolve(filePath).replaceAll('\\', '/');
}
