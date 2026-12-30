import path from 'node:path';
import { emitValibotFile } from './emitter/emit-file';
import { defaultGetSchemaName } from './naming';
import { parseFile } from './parser/parse-file';
import { analyzeDependencyGraph } from './passes/dependency-graph';
import { planImports } from './passes/imports-pass';
import { runPicklistPass } from './passes/picklist-pass';
import { runVariantPass } from './passes/variant-pass';
import { createVirtualProgram } from './program';
import type { GenerateOptions, GenerateResult, GeneratedSchemaInfo } from './types';
import { generateIntegrationTestFile } from './validator/generate-test-file';
import { verifyTypesInMemory } from './validator/verify-types';

/**
 * Generate Valibot v1 runtime schemas from TypeScript source text.
 */
export function generate(options: GenerateOptions): GenerateResult {
  const getSchemaName = options.getSchemaName ?? defaultGetSchemaName;
  const importStyle = options.importStyle ?? 'namespace';
  const objectMode = options.objectMode ?? 'object';
  const enumStrategy = options.enumStrategy ?? 'enum';
  const useVariant = options.useVariant ?? true;
  const metadataMode = options.metadataMode ?? 'actions';
  const unsupportedFallback = options.unsupportedFallback ?? 'unknown';
  const validationMode = options.validationMode ?? 'assignable';
  const keepComments = options.keepComments ?? false;
  const includeNonExported = options.includeNonExported ?? false;
  const skipValidation = options.skipValidation ?? false;

  // 1. Build TS Program & TypeChecker
  const programCtx = createVirtualProgram({
    sourceText: options.sourceText,
    sourceFilePath: options.sourceFilePath,
    tsconfigPath: options.tsconfigPath,
    exactOptionalPropertyTypesOverride: options.exactOptionalPropertyTypes,
  });

  const exactOptionalPropertyTypes =
    options.exactOptionalPropertyTypes ?? programCtx.exactOptionalPropertyTypes;

  // 2. Parse TS AST + JSDoc into IR
  const { parsedFile, warnings, errors } = parseFile({
    sourceFile: programCtx.sourceFile,
    checker: programCtx.checker,
    objectMode,
    enumStrategy,
    exactOptionalPropertyTypes,
    unsupportedFallback,
    includeNonExported,
    nameFilter: options.nameFilter,
    resolveImportPath: options.resolveImportPath,
  });

  // 3. IR Analysis & Optimization Passes
  const { ordered } = analyzeDependencyGraph(parsedFile);
  runPicklistPass(parsedFile);
  runVariantPass(parsedFile, useVariant);

  const plannedImports = planImports(ordered, parsedFile, getSchemaName);

  // Propagate `hasOptionalTuple` from referenced local declarations (e.g. Partial<User>, Omit<User, ...>)
  const optionalTupleNames = new Set<string>();
  for (const decl of ordered) {
    if (decl.hasOptionalTuple) {
      optionalTupleNames.add(decl.name);
      continue;
    }
    for (const dep of decl.dependencies) {
      if (optionalTupleNames.has(dep) && decl.schema.node.kind === 'utility') {
        const op = decl.schema.node.op;
        if (op === 'partial' || op === 'required' || op === 'omit' || op === 'pick') {
          decl.hasOptionalTuple = true;
          optionalTupleNames.add(decl.name);
          break;
        }
      }
    }
  }

  const schemas: GeneratedSchemaInfo[] = ordered.map((decl) => ({
    sourceName: decl.name,
    schemaName: getSchemaName(decl.name),
    exported: decl.exported,
    isRecursive: decl.isRecursive,
    kind: decl.kind,
    ...(decl.hasDefault ? { hasDefault: true } : {}),
    ...(decl.hasUnverifiableType ? { hasUnverifiableType: true } : {}),
    ...(decl.hasReadonly ? { hasReadonly: true } : {}),
    ...(decl.hasOptionalTuple ? { hasOptionalTuple: true } : {}),
  }));

  const getValibotSchemasFile = (sourceImportPath: string): string =>
    emitValibotFile({
      ordered,
      parsedFile,
      plannedImports,
      sourceImportPath,
      importStyle,
      metadataMode,
      keepComments,
      getSchemaName,
      headerComment: options.headerComment,
    });

  const getIntegrationTestFile = (sourceImportPath: string, schemaImportPath: string): string =>
    generateIntegrationTestFile({
      schemas,
      sourceImportPath,
      schemaImportPath,
      validationMode,
    });

  // 4. Optional in-memory type-equivalence verification
  if (!skipValidation && schemas.some((s) => s.exported && !s.hasUnverifiableType)) {
    const sourceBase = options.sourceFilePath
      ? path.basename(options.sourceFilePath).replace(/\.(?:mts|cts|tsx|ts)$/, '')
      : '__ts2v_source__';
    const virtualSchemaCode = getValibotSchemasFile(`./${sourceBase}`);
    const validationErrors = verifyTypesInMemory({
      sourceText: options.sourceText,
      schemaCode: virtualSchemaCode,
      sourceFilePath: options.sourceFilePath,
      tsconfigPath: options.tsconfigPath,
      schemas,
      validationMode,
      exactOptionalPropertyTypes,
    });
    errors.push(...validationErrors);
  }

  return {
    getValibotSchemasFile,
    getIntegrationTestFile,
    schemas,
    errors,
    warnings,
  };
}
