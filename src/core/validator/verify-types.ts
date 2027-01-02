import path from 'node:path';
import ts from 'typescript';
import { createDiagnostic } from '../diagnostics';
import {
  createInMemoryProgram,
  getSourcePath,
  getVirtualSpecifier,
  loadCompilerOptions,
  stripExtension,
} from '../program';
import type { Diagnostic, ValidationMode } from '../types';
import {
  type CheckedSchema,
  generateIntegrationTestFile,
  isVerifiable,
} from './generate-test-file';

/** A schema imported from another generated file, which may not exist yet. */
export interface ExternalSchema {
  /** Specifier used in `schemaCode` */
  moduleSpecifier: string;
  schemaName: string;
  /** Module and name of the TypeScript type it was generated from */
  sourceModule: string;
  typeName: string;
  isObject: boolean;
}

export interface VerifyTypesOptions {
  sourceText: string;
  schemaCode: string;
  sourceFilePath?: string | undefined;
  tsconfigPath?: string | undefined;
  schemas: CheckedSchema[];
  validationMode: ValidationMode;
  exactOptionalPropertyTypes?: boolean | undefined;
  externalSchemas?: ExternalSchema[];
  /** Where each declaration starts in the source file */
  locations?: Map<string, { line?: number | undefined; column?: number | undefined }>;
}

/** Type-check the generated schemas against the source types without writing any files. */
export function verifyTypesInMemory(options: VerifyTypesOptions): Diagnostic[] {
  if (!options.schemas.some(isVerifiable)) return [];

  const sourcePath = getSourcePath(options.sourceFilePath);
  const directory = path.dirname(sourcePath);
  const baseName = stripExtension(path.basename(sourcePath));
  const schemaPath = path.join(directory, `${baseName}.__ts2v_schemas__.ts`);
  const testPath = path.join(directory, `${baseName}.__ts2v_check__.ts`);

  const compilerOptions = loadCompilerOptions(options.sourceFilePath, options.tsconfigPath);
  if (options.exactOptionalPropertyTypes !== undefined) {
    compilerOptions.exactOptionalPropertyTypes = options.exactOptionalPropertyTypes;
  }

  const { resolvedModule } = ts.resolveModuleName('valibot', schemaPath, compilerOptions, ts.sys);
  if (!resolvedModule) {
    return [
      createDiagnostic(
        'warning',
        'VALIBOT_NOT_FOUND',
        'The generated types were not verified because "valibot" is not installed. ' +
          'Install it, or pass --skip-validation to hide this warning.',
      ),
    ];
  }

  const files = new Map([
    [sourcePath, options.sourceText],
    [schemaPath, options.schemaCode],
    [
      testPath,
      generateIntegrationTestFile({
        schemas: options.schemas,
        sourceImportPath: getVirtualSpecifier(options.sourceFilePath),
        schemaImportPath: `./${baseName}.__ts2v_schemas__`,
        validationMode: options.validationMode,
      }),
    ],
    ...createExternalStubs(options.externalSchemas ?? [], directory),
  ]);
  const program = createInMemoryProgram(files, compilerOptions);
  const schemaFile = program.getSourceFile(schemaPath)!;
  const testFile = program.getSourceFile(testPath)!;

  const diagnostics: Diagnostic[] = [];
  const reported = new Set<string | undefined>();
  const report = (sourceName: string | undefined, code: string, message: string) => {
    reported.add(sourceName);
    const location = {
      file: options.sourceFilePath,
      ...(sourceName ? options.locations?.get(sourceName) : {}),
    };
    diagnostics.push(createDiagnostic('error', code, message, location, sourceName));
  };

  for (const diagnostic of [
    ...program.getSyntacticDiagnostics(schemaFile),
    ...program.getSemanticDiagnostics(schemaFile),
  ]) {
    const constant = findConstantName(schemaFile, diagnostic.start ?? 0);
    const schema = options.schemas.find(({ schemaName }) => schemaName === constant);
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
    report(schema?.sourceName, `INVALID_SCHEMA_TS${diagnostic.code}`, message);
  }

  for (const diagnostic of program.getSemanticDiagnostics(testFile)) {
    const line = testFile.text.slice(0, diagnostic.start).split('\n').length - 1;
    const match = /_check_([\p{ID_Continue}$]+)/u.exec(testFile.text.split('\n')[line]!);
    // A schema that doesn't compile can't match its type either; one error is enough
    if (reported.has(match?.[1])) continue;
    report(
      match?.[1],
      'TYPE_MISMATCH',
      match
        ? `The generated schema does not match the type "${match[1]}".`
        : ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
    );
  }
  return diagnostics;
}

/** Find the top-level constant that contains a position of the generated file. */
function findConstantName(file: ts.SourceFile, position: number): string | undefined {
  const statement = file.statements.find((s) => s.pos <= position && position < s.end);
  if (!statement || !ts.isVariableStatement(statement)) return undefined;
  return statement.declarationList.declarations[0]?.name.getText(file);
}

/** Stand in for other generated files with schemas typed directly from their source types. */
function createExternalStubs(schemas: ExternalSchema[], directory: string): Map<string, string> {
  const stubs = new Map<string, string>();
  for (const [index, schema] of schemas.entries()) {
    const filePath = path.join(directory, `${schema.moduleSpecifier}.ts`);
    const header = [
      "import type * as v from 'valibot';",
      'type Entries<T> = {',
      '  [K in keyof T]-?: {} extends Pick<T, K>',
      '    ? v.OptionalSchema<v.GenericSchema<Exclude<T[K], undefined>>, undefined>',
      '    : v.GenericSchema<T[K]>;',
      '};',
    ].join('\n');
    const type = `Source${index}.${schema.typeName}`;
    const declaration = [
      `import type * as Source${index} from '${schema.sourceModule}';`,
      `export declare const ${schema.schemaName}: ${
        schema.isObject ? `v.ObjectSchema<Entries<${type}>, undefined>` : `v.GenericSchema<${type}>`
      };`,
    ].join('\n');
    stubs.set(filePath, `${stubs.get(filePath) ?? header}\n${declaration}`);
  }
  return stubs;
}
