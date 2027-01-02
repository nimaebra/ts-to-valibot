import ts from 'typescript';
import { createDiagnostic, getNodeLocation } from '../diagnostics';
import {
  type AnnotatedSchemaNode,
  type ExternalImportInfo,
  type ObjectPropertyNode,
  type ParsedDeclaration,
  type ParsedFile,
  type RefNode,
  createAnnotated,
  getChildren,
  primitive,
} from '../ir';
import type {
  Diagnostic,
  EnumStrategy,
  ObjectMode,
  UnsupportedFallback,
  SchemaLinker,
} from '../types';
import { applyJSDoc, applyMetadata } from './apply-jsdoc';
import {
  type LocalDeclaration,
  type ParseContext,
  handleUnsupported,
  warnApproximation,
} from './context';
import { type ParsedJSDoc, parseJSDoc } from './parse-jsdoc';
import { createReference, hasModifier, parseMembers, parseTypeNode } from './parse-type';
import { convertObjectProperties, getEnumMemberName } from './type-checker';

export interface ParseFileOptions {
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
  isGlobalTypesFile: (file: ts.SourceFile) => boolean;
  objectMode: ObjectMode;
  enumStrategy: EnumStrategy;
  exactOptionalPropertyTypes: boolean;
  unsupportedFallback: UnsupportedFallback;
  includeNonExported: boolean;
  nameFilter?: ((identifier: string) => boolean) | undefined;
  resolveImportPath?: ((importPath: string, fromFile: string) => string | undefined) | undefined;
  linkSchema?: SchemaLinker | undefined;
}

export interface ParseFileResult {
  parsedFile: ParsedFile;
  warnings: Diagnostic[];
  errors: Diagnostic[];
}

export function parseFile(options: ParseFileOptions): ParseFileResult {
  const { sourceFile, checker } = options;
  const localDeclarations = indexDeclarations(sourceFile, checker);
  const externalImports = indexImports(options);

  const parsed = new Map<string, { declaration: ParsedDeclaration; context: ParseContext }>();
  const genericWarnings: Diagnostic[] = [];

  for (const local of localDeclarations.values()) {
    const [statement] = local.statements;
    if (local.isGeneric) {
      const isWanted = options.nameFilter?.(local.name) ?? true;
      if (local.exportName && isWanted) {
        genericWarnings.push(
          createDiagnostic(
            'warning',
            'GENERIC_DECLARATION_SKIPPED',
            `Generic type "${local.name}" has no schema of its own; each use such as ` +
              `"${local.name}<string>" is expanded instead.`,
            getNodeLocation(statement, sourceFile),
            local.name,
          ),
        );
      }
      continue;
    }

    const context: ParseContext = {
      checker,
      isGlobalTypesFile: options.isGlobalTypesFile,
      objectMode: options.objectMode,
      exactOptionalPropertyTypes: options.exactOptionalPropertyTypes,
      unsupportedFallback: options.unsupportedFallback,
      localDeclarations,
      externalImports,
      current: {
        name: local.name,
        type: local.symbol && checker.getDeclaredTypeOfSymbol(local.symbol),
        warnings: [],
        errors: [],
        dependencies: new Set(),
        hasUnverifiableType: false,
        hasDefault: false,
        hasReadonly: false,
        hasLooseReadonly: false,
        isNarrowed: false,
      },
    };
    const declaration = parseDeclaration(local, context, options);
    parsed.set(local.name, { declaration, context });
  }

  const included = selectDeclarations(parsed, options);
  const declarations: ParsedDeclaration[] = [];
  const warnings = genericWarnings;
  const errors: Diagnostic[] = [];
  for (const [name, { declaration, context }] of parsed) {
    if (!included.has(name)) continue;
    declarations.push(declaration);
    warnings.push(...context.current.warnings);
    errors.push(...context.current.errors);
  }

  return {
    parsedFile: {
      declarations,
      externalImports,
      declarationMap: new Map(declarations.map((declaration) => [declaration.name, declaration])),
    },
    warnings: removeDuplicates(warnings),
    errors: removeDuplicates(errors),
  };
}

/** Pick the requested declarations plus everything they depend on. */
function selectDeclarations(
  parsed: Map<string, { declaration: ParsedDeclaration }>,
  options: ParseFileOptions,
): Set<string> {
  const pending = [...parsed.values()]
    .map(({ declaration }) => declaration)
    .filter(
      ({ name, exportName }) =>
        (options.includeNonExported || exportName !== undefined) &&
        (options.nameFilter?.(name) ?? true),
    )
    .map(({ name }) => name);

  const included = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop()!;
    if (included.has(name)) continue;
    included.add(name);
    pending.push(...parsed.get(name)!.declaration.dependencies);
  }
  return included;
}

function indexDeclarations(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): Map<string, LocalDeclaration> {
  const exportNames = getExportNames(sourceFile, checker);
  const declarations = new Map<string, LocalDeclaration>();

  for (const statement of sourceFile.statements) {
    if (
      !ts.isInterfaceDeclaration(statement) &&
      !ts.isTypeAliasDeclaration(statement) &&
      !ts.isEnumDeclaration(statement)
    ) {
      continue;
    }

    const name = statement.name.text;
    let declaration = declarations.get(name);
    if (!declaration) {
      const symbol = checker.getSymbolAtLocation(statement.name);
      // Exported declarations have a separate local symbol; types point at the exported one
      const resolved = symbol && checker.getExportSymbolOfSymbol(symbol);
      const exportName = resolved && exportNames.get(resolved);
      declaration = {
        name,
        kind: getKind(statement),
        statements: [],
        symbol: resolved,
        isGeneric: false,
        enumValues: new Map(),
        ...(exportName ? { exportName } : {}),
      };
      declarations.set(name, declaration);
    }

    declaration.statements.push(statement);
    if (ts.isEnumDeclaration(statement)) {
      readEnumValues(statement, checker, declaration.enumValues);
    } else {
      declaration.isGeneric ||= Boolean(statement.typeParameters?.length);
    }
  }
  return declarations;
}

function getKind(statement: LocalDeclaration['statements'][number]): LocalDeclaration['kind'] {
  if (ts.isInterfaceDeclaration(statement)) return 'interface';
  if (ts.isTypeAliasDeclaration(statement)) return 'type';
  return hasModifier(statement, ts.SyntaxKind.ConstKeyword) ? 'constEnum' : 'enum';
}

/** Map each exported symbol to its public name, covering `export { A as B }` and defaults. */
function getExportNames(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): Map<ts.Symbol, string> {
  const names = new Map<ts.Symbol, string>();
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return names;

  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const target =
      exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const name = exported.getName();
    const localName = target.declarations?.map(ts.getNameOfDeclaration).find(Boolean)?.getText();
    // Prefer the declared name when a type is exported more than once
    if (!names.has(target) || name === localName) names.set(target, name);
  }
  return names;
}

function indexImports(options: ParseFileOptions): Map<string, ExternalImportInfo> {
  const { sourceFile, checker } = options;
  const imports = new Map<string, ExternalImportInfo>();

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;

    const moduleSpecifier = statement.moduleSpecifier.text;
    const resolved = options.resolveImportPath?.(moduleSpecifier, sourceFile.fileName);

    for (const element of bindings.elements) {
      const importedName = element.propertyName?.text ?? element.name.text;
      const linked = resolved
        ? undefined
        : options.linkSchema?.(moduleSpecifier, sourceFile.fileName, importedName);
      const symbol = checker.getSymbolAtLocation(element.name);
      const target =
        symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const type = target && checker.getDeclaredTypeOfSymbol(target);
      imports.set(element.name.text, {
        importedName,
        moduleSpecifier,
        isObject: Boolean(
          type &&
          // Recursive schemas are typed as `v.GenericSchema`, which has no entries
          !linked?.isRecursive &&
          type.flags & ts.TypeFlags.Object &&
          !checker.isArrayType(type) &&
          !checker.isTupleType(type) &&
          type.getProperties().length > 0 &&
          type.getCallSignatures().length === 0,
        ),
        ...(resolved ? { resolvedSchemaModule: resolved } : {}),
        ...(linked
          ? { resolvedSchemaModule: linked.module, resolvedSchemaName: linked.schemaName }
          : {}),
      });
    }
  }
  return imports;
}

function parseDeclaration(
  local: LocalDeclaration,
  ctx: ParseContext,
  options: ParseFileOptions,
): ParsedDeclaration {
  const docs = local.statements.map((statement) => ({ statement, jsdoc: parseJSDoc(statement) }));
  const documented = docs.find(({ jsdoc }) => jsdoc.comment) ?? docs[0]!;
  const { jsdoc } = documented;

  const schema = parseSchema(local, jsdoc, ctx, options);
  const type = ctx.current.type ?? ctx.checker.getAnyType();
  if (local.kind === 'enum' || local.kind === 'constEnum') {
    applyMetadata(schema, jsdoc, type, ctx, documented.statement);
  } else {
    applyJSDoc(schema, jsdoc, type, ctx, documented.statement);
  }

  const { current } = ctx;
  const statement = documented.statement;
  const { line, column } = getNodeLocation(statement.name, statement.getSourceFile());
  return {
    name: local.name,
    kind: local.kind,
    ...(local.exportName ? { exportName: local.exportName } : {}),
    schema,
    ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
    isRecursive: false,
    hasUnverifiableType: current.hasUnverifiableType,
    hasDefault: current.hasDefault,
    hasReadonly: current.hasReadonly,
    hasLooseReadonly: current.hasLooseReadonly,
    // Loose objects are typed with an extra index signature
    isNarrowed: current.isNarrowed || hasLooseObject(schema),
    dependencies: current.dependencies,
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  };
}

function hasLooseObject({ node }: AnnotatedSchemaNode): boolean {
  if (node.kind === 'object' && node.mode === 'looseObject') return true;
  return getChildren(node).some(hasLooseObject);
}

function parseSchema(
  local: LocalDeclaration,
  jsdoc: ParsedJSDoc,
  ctx: ParseContext,
  options: ParseFileOptions,
): AnnotatedSchemaNode {
  const [statement] = local.statements;
  if (ctx.current.type && ctx.current.type.flags & ts.TypeFlags.Never) return primitive('never');
  if (ts.isTypeAliasDeclaration(statement!)) return parseTypeNode(statement.type, ctx);
  if (ts.isEnumDeclaration(statement!)) return parseEnum(local, ctx, options);

  const interfaces = local.statements.filter(ts.isInterfaceDeclaration);
  return parseInterface(interfaces, jsdoc.objectModeOverride ?? options.objectMode, ctx);
}

function parseEnum(
  local: LocalDeclaration,
  ctx: ParseContext,
  options: ParseFileOptions,
): AnnotatedSchemaNode {
  const values = [...local.enumValues.values()];
  const isImportable = local.kind === 'enum' && local.exportName !== undefined;
  if (isImportable && options.enumStrategy === 'enum') {
    return createAnnotated({ kind: 'enum', enumName: local.name, values });
  }

  if (local.kind === 'enum' && !local.exportName) {
    warnApproximation(
      ctx,
      local.statements[0],
      'ENUM_NOT_EXPORTED',
      `Enum "${local.name}" is not exported, so its values were copied into the schema.`,
    );
  }
  // String enum members are nominal, so their plain values are not assignable to the enum
  if (values.some((value) => typeof value === 'string')) ctx.current.hasUnverifiableType = true;
  return createAnnotated({ kind: 'picklist', values: [...new Set(values)] });
}

function parseInterface(
  interfaces: ts.InterfaceDeclaration[],
  mode: ObjectMode,
  ctx: ParseContext,
): AnnotatedSchemaNode {
  const schema = parseMembers(
    interfaces.flatMap((declaration) => [...declaration.members]),
    ctx,
    mode,
  );

  const extendsRefs: RefNode[] = [];
  const inherited: ObjectPropertyNode[] = [];
  let inheritedRest: AnnotatedSchemaNode | undefined;

  const parents = interfaces
    .flatMap((declaration) => declaration.heritageClauses ?? [])
    .flatMap((clause) => [...clause.types]);
  for (const parent of parents) {
    const reference = createParentReference(parent, ctx);
    if (reference) {
      extendsRefs.push(reference);
      continue;
    }
    const type = ctx.checker.getTypeAtLocation(parent);
    const isExpandable =
      type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) &&
      !ctx.checker.isArrayType(type) &&
      !ctx.checker.isTupleType(type);
    if (!isExpandable) {
      handleUnsupported(
        ctx,
        parent,
        'UNSUPPORTED_PARENT',
        `The inherited type "${parent.getText()}" cannot be converted and was ignored.`,
      );
      continue;
    }
    const { node } = convertObjectProperties(type, ctx, parent);
    if (node.kind === 'object') {
      inherited.push(...node.entries);
      inheritedRest ??= node.rest;
    } else if (node.kind === 'record') {
      inheritedRest ??= node.value;
    }
  }
  if (parents.length === 0) return schema;

  const own =
    schema.node.kind === 'object'
      ? schema.node
      : { entries: [], rest: schema.node.kind === 'record' ? schema.node.value : undefined };
  const ownNames = new Set(own.entries.map(({ name }) => name));
  const rest = own.rest ?? inheritedRest;
  return createAnnotated({
    kind: 'object',
    mode,
    entries: [...inherited.filter(({ name }) => !ownNames.has(name)), ...own.entries],
    ...(rest ? { rest } : {}),
    ...(extendsRefs.length > 0 ? { extendsRefs } : {}),
  });
}

/** Reference a parent whose schema has `.entries`, or return undefined to expand it inline. */
function createParentReference(
  parent: ts.ExpressionWithTypeArguments,
  ctx: ParseContext,
): RefNode | undefined {
  if (!ts.isIdentifier(parent.expression) || parent.typeArguments?.length) return undefined;
  const name = parent.expression.text;
  const type = ctx.checker.getTypeAtLocation(parent);
  const external = ctx.externalImports.get(name);
  const isObject = external ? external.isObject : Boolean(type.flags & ts.TypeFlags.Object);
  return isObject ? createReference(name, ctx) : undefined;
}

function readEnumValues(
  statement: ts.EnumDeclaration,
  checker: ts.TypeChecker,
  values: Map<string, string | number>,
): void {
  for (const member of statement.members) {
    const value = checker.getConstantValue(member);
    if (value !== undefined) values.set(getEnumMemberName(member), value);
  }
}

function removeDuplicates(diagnostics: Diagnostic[]): Diagnostic[] {
  const unique = new Map(diagnostics.map((diagnostic) => [JSON.stringify(diagnostic), diagnostic]));
  return [...unique.values()];
}
