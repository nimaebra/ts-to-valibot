import { createDiagnostic } from './diagnostics';
import { emitValibotFile, getReferenceKey } from './emitter/emit-file';
import type { ParsedDeclaration, ParsedFile } from './ir';
import { defaultGetSchemaName, isValidIdentifier } from './naming';
import { parseFile } from './parser/parse-file';
import { analyzeDependencyGraph, propagateFlags } from './passes/dependency-graph';
import { type PlannedImports, planImports } from './passes/imports-pass';
import { runObjectPass } from './passes/object-pass';
import { runUnionPass } from './passes/union-pass';
import { runUnionOrderPass } from './passes/union-order-pass';
import { runVariantPass } from './passes/variant-pass';
import {
  createSourceProgram,
  getDependencies,
  getSourceErrors,
  getVirtualSpecifier,
} from './program';
import type {
  Diagnostic,
  GenerateOptions,
  GenerateResult,
  GeneratedSchemaInfo,
  SchemaLinker,
} from './types';
import { type CheckedSchema, generateIntegrationTestFile } from './validator/generate-test-file';
import { type ExternalSchema, verifyTypesInMemory } from './validator/verify-types';

/**
 * Generate Valibot v1 schemas from TypeScript source text.
 */
export function generate(options: GenerateOptions): GenerateResult {
  return generateLinked(options);
}

/** Like `generate`, with exact information about the schemas in other generated files. */
export function generateLinked(
  options: GenerateOptions,
  linkSchema?: SchemaLinker,
): GenerateResult {
  const getSchemaName = options.getSchemaName ?? defaultGetSchemaName;
  const objectMode = options.objectMode ?? 'object';
  const validationMode = options.validationMode ?? 'assignable';

  const context = createSourceProgram(options);
  const { sourceFile, checker, isGlobalTypesFile, exactOptionalPropertyTypes } = context;
  const sourceErrors = getSourceErrors(context);

  const { parsedFile, warnings, errors } = parseFile({
    sourceFile,
    checker,
    isGlobalTypesFile,
    objectMode,
    enumStrategy: options.enumStrategy ?? 'enum',
    exactOptionalPropertyTypes,
    unsupportedFallback: options.unsupportedFallback ?? 'unknown',
    includeNonExported: options.includeNonExported ?? false,
    nameFilter: options.nameFilter,
    resolveImportPath: options.resolveImportPath,
    linkSchema,
  });

  const { ordered } = analyzeDependencyGraph(parsedFile);
  runUnionPass(parsedFile);
  runObjectPass(parsedFile, objectMode, (declaration, target) => {
    declaration.hasUnverifiableType = true;
    const message =
      `A utility type applied to "${target}" inside "${target}" itself is not checked. ` +
      'Move it to a type that is not part of the cycle.';
    warnings.push(
      createDiagnostic(
        'warning',
        'RECURSIVE_UTILITY',
        message,
        { file: sourceFile.fileName, line: declaration.line, column: declaration.column },
        declaration.name,
      ),
    );
  });
  // The object pass can find more schemas that can't be verified
  propagateFlags(ordered, parsedFile);
  runVariantPass(parsedFile, options.useVariant ?? true);
  runUnionOrderPass(parsedFile);

  const plannedImports = planImports(ordered);
  const schemas = ordered.map((declaration) =>
    createSchemaInfo(declaration, getSchemaName(declaration.name)),
  );
  const checkedSchemas = ordered.map((declaration, index) =>
    createCheckedSchema(declaration, schemas[index]!),
  );
  const nameErrors = findNameErrors(ordered, getSchemaName, sourceFile.fileName);
  errors.unshift(...sourceErrors);
  errors.push(...nameErrors);

  const emit = (sourceImportPath: string, mapSchemaModule?: (path: string) => string): string =>
    emitValibotFile({
      declarations: ordered,
      plannedImports,
      sourceImportPath,
      importStyle: options.importStyle ?? 'namespace',
      metadataMode: options.metadataMode ?? 'actions',
      keepComments: options.keepComments ?? false,
      getSchemaName,
      headerComment: options.headerComment,
      ...(mapSchemaModule ? { mapSchemaModule } : {}),
    });

  if (schemas.length === 0 && sourceErrors.length === 0) {
    warnings.push(
      createDiagnostic(
        'warning',
        'NO_SCHEMAS',
        'No schemas were generated. Schemas are made from top-level types, interfaces, and enums ' +
          'that are exported and not generic; classes, namespaces, and re-exports are skipped.',
        { file: sourceFile.fileName },
      ),
    );
  }

  // These errors already break the generated file, so type errors would only repeat them
  const isBroken = sourceErrors.length > 0 || nameErrors.length > 0;
  if (!options.skipValidation && !isBroken) {
    const externalSchemas = collectExternalSchemas(plannedImports, parsedFile, getSchemaName);
    const modules = [...new Set(externalSchemas.map(({ moduleSpecifier }) => moduleSpecifier))];
    const mapModule = (path: string) => `./__ts2v_external_${modules.indexOf(path)}__`;

    const diagnostics = verifyTypesInMemory({
      sourceText: options.sourceText,
      schemaCode: emit(getVirtualSpecifier(options.sourceFilePath), mapModule),
      sourceFilePath: options.sourceFilePath,
      tsconfigPath: options.tsconfigPath,
      schemas: checkedSchemas,
      validationMode,
      exactOptionalPropertyTypes,
      externalSchemas: externalSchemas.map((schema) => ({
        ...schema,
        moduleSpecifier: mapModule(schema.moduleSpecifier),
      })),
      locations: new Map(ordered.map((declaration) => [declaration.name, declaration])),
    });
    for (const diagnostic of diagnostics) {
      (diagnostic.level === 'error' ? errors : warnings).push(diagnostic);
    }
  }

  return {
    getValibotSchemasFile: (sourceImportPath) => emit(sourceImportPath),
    getIntegrationTestFile: (sourceImportPath, schemaImportPath) =>
      generateIntegrationTestFile({
        schemas: checkedSchemas,
        sourceImportPath,
        schemaImportPath,
        validationMode,
      }),
    schemas,
    errors,
    warnings,
    dependencies: getDependencies(context),
  };
}

function createSchemaInfo(declaration: ParsedDeclaration, schemaName: string): GeneratedSchemaInfo {
  const { name, exportName } = declaration;
  return {
    sourceName: name,
    schemaName,
    exported: exportName !== undefined,
    isRecursive: declaration.isRecursive,
    kind: declaration.kind,
    ...(exportName && exportName !== name ? { exportName } : {}),
  };
}

/** Add what the type check needs to know, which isn't part of the public result. */
function createCheckedSchema(
  declaration: ParsedDeclaration,
  schema: GeneratedSchemaInfo,
): CheckedSchema {
  const { hasDefault, hasUnverifiableType, hasReadonly, hasLooseReadonly, isNarrowed } =
    declaration;
  return { ...schema, hasDefault, hasUnverifiableType, hasReadonly, hasLooseReadonly, isNarrowed };
}

/** Report schema names that would make the generated file invalid. */
function findNameErrors(
  declarations: ParsedDeclaration[],
  getSchemaName: (identifier: string) => string,
  file: string,
): Diagnostic[] {
  const errors: Diagnostic[] = [];
  const owners = new Map<string, string>();

  for (const { name, line, column } of declarations) {
    const schemaName = getSchemaName(name);
    const owner = owners.get(schemaName);
    owners.set(schemaName, owner ?? name);

    let error: [code: string, message: string] | undefined;
    if (!isValidIdentifier(schemaName)) {
      error = ['INVALID_SCHEMA_NAME', `"${schemaName}" is not a valid variable name.`];
    } else if (owner) {
      const message =
        `"${owner}" and "${name}" would both generate "${schemaName}". ` +
        'Rename one of them, or set getSchemaName.';
      error = ['DUPLICATE_SCHEMA_NAME', message];
    }
    if (error) errors.push(createDiagnostic('error', ...error, { file, line, column }, name));
  }
  return errors;
}

function collectExternalSchemas(
  plannedImports: PlannedImports,
  parsedFile: ParsedFile,
  getSchemaName: (identifier: string) => string,
): ExternalSchema[] {
  const schemas = new Map<string, ExternalSchema>();
  for (const reference of plannedImports.externalSchemas) {
    const info = [...parsedFile.externalImports.values()].find(
      ({ importedName, resolvedSchemaModule }) =>
        importedName === reference.targetName && resolvedSchemaModule === reference.externalModule,
    )!;
    schemas.set(getReferenceKey(reference), {
      moduleSpecifier: reference.externalModule!,
      schemaName: reference.externalSchemaName ?? getSchemaName(reference.targetName),
      sourceModule: info.moduleSpecifier,
      typeName: info.importedName,
      isObject: info.isObject,
    });
  }
  return [...schemas.values()];
}
