import type ts from 'typescript';
import { createDiagnostic, getNodeLocation } from '../diagnostics';
import {
  type AnnotatedSchemaNode,
  type DeclarationKind,
  type ExternalImportInfo,
  createAnnotated,
  primitive,
} from '../ir';
import type { Diagnostic, ObjectMode, UnsupportedFallback } from '../types';

export interface LocalDeclaration {
  name: string;
  kind: DeclarationKind;
  /** Every declaration with this name; interfaces and enums can be merged */
  statements: (ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.EnumDeclaration)[];
  symbol: ts.Symbol | undefined;
  exportName?: string;
  isGeneric: boolean;
  /** Member name to value, for enums */
  enumValues: Map<string, string | number>;
}

export interface ParseContext {
  checker: ts.TypeChecker;
  /** True for files that declare globals: TypeScript's libs and @types/node */
  isGlobalTypesFile: (file: ts.SourceFile) => boolean;
  objectMode: ObjectMode;
  exactOptionalPropertyTypes: boolean;
  unsupportedFallback: UnsupportedFallback;
  localDeclarations: Map<string, LocalDeclaration>;
  /** Local names of types imported from other files */
  externalImports: Map<string, ExternalImportInfo>;

  /** State of the declaration being parsed */
  current: {
    name: string;
    /** Resolved type of the declaration, used to detect recursion through generics */
    type: ts.Type | undefined;
    warnings: Diagnostic[];
    errors: Diagnostic[];
    dependencies: Set<string>;
    hasUnverifiableType: boolean;
    hasDefault: boolean;
    hasReadonly: boolean;
    hasLooseReadonly: boolean;
    isNarrowed: boolean;
  };
}

export function warn(
  ctx: ParseContext,
  node: ts.Node | undefined,
  code: string,
  message: string,
): void {
  const location = getNodeLocation(node, node?.getSourceFile());
  ctx.current.warnings.push(createDiagnostic('warning', code, message, location, ctx.current.name));
}

/** Warn that the generated schema is looser than the source type and skip its verification. */
export function warnApproximation(
  ctx: ParseContext,
  node: ts.Node | undefined,
  code: string,
  message: string,
): void {
  ctx.current.hasUnverifiableType = true;
  warn(ctx, node, code, message);
}

/** Report a construct with no Valibot equivalent and return the configured fallback. */
export function handleUnsupported(
  ctx: ParseContext,
  node: ts.Node | undefined,
  code: string,
  message: string,
  fallback?: AnnotatedSchemaNode,
): AnnotatedSchemaNode {
  ctx.current.hasUnverifiableType = true;
  if (ctx.unsupportedFallback === 'error') {
    const location = getNodeLocation(node, node?.getSourceFile());
    ctx.current.errors.push(createDiagnostic('error', code, message, location, ctx.current.name));
  } else {
    warn(ctx, node, code, message);
  }
  return fallback ?? primitive(ctx.unsupportedFallback === 'any' ? 'any' : 'unknown');
}

export function createFunctionSchema(ctx: ParseContext, node: ts.Node | undefined) {
  warnApproximation(
    ctx,
    node,
    'FUNCTION_TYPE_APPROX',
    'Function parameters and return types are not checked at runtime.',
  );
  return primitive('function');
}

export function createPromiseSchema(ctx: ParseContext, node: ts.Node | undefined) {
  warnApproximation(
    ctx,
    node,
    'PROMISE_TYPE_APPROX',
    'The resolved value of a Promise is not checked at runtime.',
  );
  return primitive('promise');
}

/** Build the schema for one enum member, by reference when the enum can be imported. */
export function createEnumMemberSchema(
  ctx: ParseContext,
  declaration: LocalDeclaration,
  memberName: string,
): AnnotatedSchemaNode {
  const value = declaration.enumValues.get(memberName)!;
  if (declaration.kind === 'enum' && declaration.exportName) {
    ctx.current.dependencies.add(declaration.name);
    const enumRef = { enumName: declaration.name, memberName };
    return createAnnotated({ kind: 'literal', value, enumRef });
  }
  // String enum members are nominal, so a plain literal is not assignable to them
  if (typeof value === 'string') ctx.current.hasUnverifiableType = true;
  return createAnnotated({ kind: 'literal', value });
}

export function markReadonly(ctx: ParseContext, schema: AnnotatedSchemaNode): AnnotatedSchemaNode {
  schema.actions.push({ kind: 'readonly' });
  ctx.current.hasReadonly = true;
  return schema;
}
