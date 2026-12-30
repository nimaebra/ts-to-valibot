import path from 'node:path';
import ts from 'typescript';
import { createDiagnostic } from '../diagnostics';
import { loadCompilerOptions } from '../program';
import type { Diagnostic, GeneratedSchemaInfo, ValidationMode } from '../types';
import { generateIntegrationTestFile } from './generate-test-file';

export interface VerifyTypesOptions {
  sourceText: string;
  schemaCode: string;
  sourceFilePath?: string;
  tsconfigPath?: string;
  schemas: GeneratedSchemaInfo[];
  validationMode: ValidationMode;
  exactOptionalPropertyTypes?: boolean;
}

/**
 * Verify in memory that every exported generated Valibot schema matches its
 * original TypeScript type without writing any files to disk.
 */
export function verifyTypesInMemory(options: VerifyTypesOptions): Diagnostic[] {
  const testable = options.schemas.filter((s) => s.exported && !s.hasUnverifiableType);
  if (testable.length === 0) return [];

  const baseDir = options.sourceFilePath
    ? path.dirname(path.resolve(options.sourceFilePath))
    : process.cwd();

  const sourcePath = options.sourceFilePath
    ? path.resolve(options.sourceFilePath)
    : path.join(baseDir, '__ts2v_source__.ts');
  const sourceBase = path.basename(sourcePath).replace(/\.(?:mts|cts|tsx|ts)$/, '');
  const schemaPath = path.join(baseDir, `${sourceBase}.__ts2v_schemas__.ts`);
  const testPath = path.join(baseDir, `${sourceBase}.__ts2v_check__.ts`);

  const sourceImportPath = `./${sourceBase}`;
  const schemaImportPath = `./${sourceBase}.__ts2v_schemas__`;

  // Rewrite schema code to use the virtual source filename if it imports `./source`
  const testCode = generateIntegrationTestFile({
    schemas: options.schemas,
    sourceImportPath,
    schemaImportPath,
    validationMode: options.validationMode,
  });

  const compilerOptions = loadCompilerOptions(options.sourceFilePath, options.tsconfigPath);
  if (options.exactOptionalPropertyTypes !== undefined) {
    compilerOptions.exactOptionalPropertyTypes = options.exactOptionalPropertyTypes;
  }

  const virtualFiles = new Map<string, string>();
  virtualFiles.set(norm(sourcePath), options.sourceText);
  virtualFiles.set(norm(schemaPath), options.schemaCode);
  virtualFiles.set(norm(testPath), testCode);

  const baseHost = ts.createCompilerHost(compilerOptions, true);
  const host: ts.CompilerHost = {
    ...baseHost,
    fileExists: (fileName) => {
      if (virtualFiles.has(norm(fileName))) return true;
      return baseHost.fileExists(fileName);
    },
    readFile: (fileName) => {
      const content = virtualFiles.get(norm(fileName));
      if (content !== undefined) return content;
      return baseHost.readFile(fileName);
    },
    getSourceFile: (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
      const content = virtualFiles.get(norm(fileName));
      if (content !== undefined) {
        return ts.createSourceFile(fileName, content, languageVersion, true);
      }
      return baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
    },
  };

  const program = ts.createProgram([sourcePath, schemaPath, testPath], compilerOptions, host);
  const testSf = program.getSourceFile(testPath);
  const schemaSf = program.getSourceFile(schemaPath);
  if (!testSf) return [];

  const tsDiagnostics = [
    ...(schemaSf ? program.getSemanticDiagnostics(schemaSf) : []),
    ...program.getSemanticDiagnostics(testSf),
  ];

  const errors: Diagnostic[] = [];
  for (const diag of tsDiagnostics) {
    const message = ts.flattenDiagnosticMessageText(diag.messageText, '\n');
    const loc =
      diag.file && diag.start !== undefined
        ? diag.file.getLineAndCharacterOfPosition(diag.start)
        : undefined;
    let symbol: string | undefined;
    if (diag.file && loc !== undefined) {
      const lineText = diag.file.getText().split('\n')[loc.line] ?? '';
      const m = lineText.match(/_check_([A-Za-z0-9_$]+)/);
      if (m) symbol = m[1];
    }

    errors.push(
      createDiagnostic(
        'error',
        `TYPE_MISMATCH_TS${diag.code}`,
        message,
        {
          file: options.sourceFilePath ?? diag.file?.fileName,
          ...(loc ? { line: loc.line + 1, column: loc.character + 1 } : {}),
        },
        symbol,
      ),
    );
  }

  return errors;
}

function norm(p: string): string {
  return path.resolve(p).replace(/\\/g, '/');
}
