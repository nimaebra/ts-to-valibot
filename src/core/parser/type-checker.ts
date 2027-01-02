import ts from 'typescript';
import {
  type AnnotatedSchemaNode,
  type DefaultValue,
  type ObjectPropertyNode,
  type SchemaNode,
  createAnnotated,
  isPrimitive,
  primitive,
} from '../ir';
import { applyJSDoc, resolveDefault } from './apply-jsdoc';
import {
  type LocalDeclaration,
  type ParseContext,
  createEnumMemberSchema,
  createFunctionSchema,
  createPromiseSchema,
  handleUnsupported,
  markReadonly,
  warn,
  warnApproximation,
} from './context';
import { wrapOptionality } from './optionality';
import { getBigIntValue, isContradiction } from './literal-fit';
import { parseJSDoc } from './parse-jsdoc';
import { createTemplateLiteralRegex } from './template-literal';

/** Globals whose instances can't be told apart from primitives or plain objects. */
const NON_INSTANCE_GLOBALS = new Set(['Object', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt']);

/**
 * Convert a resolved `ts.Type` to IR. Used wherever the syntax alone isn't enough:
 * instantiated generics, mapped and conditional types, `keyof`, `typeof`, indexed access,
 * and types imported from files without generated schemas.
 */
export function convertTsType(
  type: ts.Type,
  ctx: ParseContext,
  origin?: ts.Node,
  parents: readonly ts.Type[] = [],
): AnnotatedSchemaNode {
  const reference = resolveReference(type, ctx, parents.length > 0);
  if (reference) return reference;

  const simple = convertPrimitive(type, ctx, origin);
  if (simple) return simple;

  if (parents.includes(type)) {
    return handleUnsupported(
      ctx,
      origin,
      'RECURSIVE_TYPE',
      `"${ctx.checker.typeToString(type)}" refers to itself and has no schema of its own. ` +
        'Declare it as a non-generic type in this file.',
    );
  }

  const path = [...parents, type];
  const convert = (part: ts.Type) => convertTsType(part, ctx, origin, path);

  if (type.isUnion()) {
    // `boolean` is stored as `true | false`; createUnion joins them again
    return createUnion(type.types.map(convert));
  }

  if (type.isIntersection()) {
    const base = type.types.find(isPrimitiveType);
    if (base) return createBrandedSchema(ctx, origin, convert(base));
    const merged = mergeIntersection(type, ctx, origin, path);
    if (merged) return merged;
    return createAnnotated({ kind: 'intersection', options: type.types.map(convert) });
  }

  if (!(type.flags & ts.TypeFlags.Object)) {
    return handleUnsupported(
      ctx,
      origin,
      'UNSUPPORTED_COMPLEX_TYPE',
      `"${ctx.checker.typeToString(type)}" cannot be resolved to a concrete type.`,
    );
  }

  if (ctx.checker.isTupleType(type)) {
    return convertTuple(type as ts.TupleTypeReference, ctx, origin, convert);
  }
  if (ctx.checker.isArrayType(type)) {
    const [item] = ctx.checker.getTypeArguments(type as ts.TypeReference);
    const array = createAnnotated({ kind: 'array', item: convert(item!) });
    return type.getSymbol()?.getName() === 'ReadonlyArray' ? markReadonly(ctx, array) : array;
  }

  return (
    convertGlobalObject(type, ctx, origin, convert) ??
    convertObjectProperties(type, ctx, origin, path)
  );
}

export function isPrimitiveType(type: ts.Type): boolean {
  const flags =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.ESSymbolLike;
  return Boolean(type.flags & flags) && !(type.flags & ts.TypeFlags.EnumLike);
}

/** Keep the base of a branded primitive: the brand only exists at compile time. */
export function createBrandedSchema(
  ctx: ParseContext,
  node: ts.Node | undefined,
  base: AnnotatedSchemaNode,
): AnnotatedSchemaNode {
  const message = 'The brand of a branded type is not checked.';
  warnApproximation(ctx, node, 'BRANDED_TYPE_APPROX', message);
  return base;
}

/**
 * Merge an intersection into one object when one of its parts is a closed object, because
 * closed objects reject each other's keys.
 */
export function mergeIntersection(
  type: ts.Type,
  ctx: ParseContext,
  origin: ts.Node | undefined,
  path?: readonly ts.Type[],
  parts: readonly ts.Type[] = type.isUnionOrIntersection() ? type.types : [type],
): AnnotatedSchemaNode | undefined {
  if (!type.isUnion() && isContradiction(type, parts)) return primitive('never');

  // Parts can contradict each other, and Valibot's types express that differently
  const hasConflict = type.getProperties().some((property) => {
    const { flags } = ctx.checker.getTypeOfSymbol(property);
    if (flags & (ts.TypeFlags.Never | ts.TypeFlags.Undefined)) return true;
    if (!ctx.exactOptionalPropertyTypes || property.flags & ts.SymbolFlags.Optional) return false;
    return parts.some(
      (part) => (part.getProperty(property.getName())?.flags ?? 0) & ts.SymbolFlags.Optional,
    );
  });
  if (hasConflict) ctx.current.hasUnverifiableType = true;

  const isStrict = ctx.objectMode === 'strictObject' || parts.some((part) => isClosed(part, ctx));
  if (!isStrict || !canMerge(type, ctx)) return undefined;

  const branches = type.isUnion() ? type.types : [type];
  return createUnion(
    branches.map((branch) =>
      convertObjectProperties(branch, ctx, origin, [...(path ?? []), branch], 'strictObject'),
    ),
  );
}

/** True for types whose properties say everything about them. */
function canMerge(type: ts.Type, ctx: ParseContext): boolean {
  if (type.isUnionOrIntersection()) return type.types.every((part) => canMerge(part, ctx));
  const symbol = type.getSymbol();
  const isInstance =
    symbol &&
    symbol.flags & ts.SymbolFlags.Value &&
    symbol.declarations?.some((d) => ctx.isGlobalTypesFile(d.getSourceFile()));
  return (
    Boolean(type.flags & ts.TypeFlags.Object) &&
    !isInstance &&
    !ctx.checker.isArrayType(type) &&
    !ctx.checker.isTupleType(type) &&
    type.getCallSignatures().length === 0 &&
    type.getConstructSignatures().length === 0
  );
}

/** True when a part of a type is an object marked with `@strict`. */
function isClosed(type: ts.Type, ctx: ParseContext): boolean {
  for (const symbol of [type.aliasSymbol, type.getSymbol()]) {
    for (const declaration of symbol?.declarations ?? []) {
      // `v.partial` and others keep the mode of the object they are applied to
      if (symbol === type.aliasSymbol && ctx.isGlobalTypesFile(declaration.getSourceFile())) {
        const [target] = type.aliasTypeArguments ?? [];
        if (target && isClosed(target, ctx)) return true;
      } else if (parseJSDoc(declaration).objectModeOverride === 'strictObject') {
        return true;
      }
    }
  }
  return type.isUnionOrIntersection() && type.types.some((part) => isClosed(part, ctx));
}

/** Reuse the schema of a local declaration instead of expanding its type again. */
function resolveReference(
  type: ts.Type,
  ctx: ParseContext,
  isNested: boolean,
): AnnotatedSchemaNode | undefined {
  const { current } = ctx;
  // An alias of a utility type keeps the utility's name, so compare the type itself as well
  const name = type === current.type ? current.name : findLocalDeclaration(type, ctx)?.name;
  // At the top level this is the declaration being converted; deeper down it is recursion
  if (!name || (name === current.name && !isNested)) return undefined;
  current.dependencies.add(name);
  return createAnnotated({ kind: 'ref', targetName: name });
}

/** Find the non-generic local declaration a type comes from, by its alias or its own name. */
function findLocalDeclaration(type: ts.Type, ctx: ParseContext): LocalDeclaration | undefined {
  for (const symbol of [type.aliasSymbol, type.getSymbol()]) {
    const declaration = symbol && ctx.localDeclarations.get(symbol.getName());
    if (declaration?.isGeneric === false && declaration.symbol === symbol) return declaration;
  }
  return undefined;
}

function convertPrimitive(
  type: ts.Type,
  ctx: ParseContext,
  origin: ts.Node | undefined,
): AnnotatedSchemaNode | undefined {
  const { flags } = type;
  if (flags & ts.TypeFlags.Never) return primitive('never');
  if (isUnresolved(type)) return createUnresolvedSchema(ctx, origin);
  if (flags & ts.TypeFlags.Any) return primitive('any');
  if (flags & ts.TypeFlags.Unknown) return primitive('unknown');
  if (flags & ts.TypeFlags.Void) return primitive('void');
  if (flags & ts.TypeFlags.Undefined) return primitive('undefined');
  if (flags & ts.TypeFlags.Null) return primitive('null');
  if (flags & ts.TypeFlags.String) return primitive('string');
  if (flags & ts.TypeFlags.Number) return primitive('number');
  if (flags & ts.TypeFlags.BigInt) return primitive('bigint');
  if (flags & ts.TypeFlags.Boolean) return primitive('boolean');
  if (flags & ts.TypeFlags.ESSymbolLike) return convertSymbol(ctx, type.flags);
  if (flags & ts.TypeFlags.NonPrimitive) return createNonPrimitiveSchema(ctx);
  if (flags & ts.TypeFlags.EnumLiteral && !type.isUnion()) {
    return convertEnumMember(type, ctx, origin);
  }
  if (type.isStringLiteral() || type.isNumberLiteral()) {
    return createAnnotated({ kind: 'literal', value: type.value });
  }
  if (flags & ts.TypeFlags.BooleanLiteral) {
    return createAnnotated({ kind: 'literal', value: ctx.checker.typeToString(type) === 'true' });
  }
  if (flags & ts.TypeFlags.BigIntLiteral) {
    return createAnnotated({ kind: 'literal', value: getBigIntValue(type)! });
  }
  if (flags & (ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) {
    return createTemplateLiteralSchema(type, ctx, origin);
  }
  return undefined;
}

/** TypeScript uses a separate `any` for names it can't find. */
export function isUnresolved(type: ts.Type): boolean {
  const { intrinsicName } = type as { intrinsicName?: string };
  return Boolean(type.flags & ts.TypeFlags.Any) && intrinsicName === 'error';
}

export function createUnresolvedSchema(
  ctx: ParseContext,
  node: ts.Node | undefined,
): AnnotatedSchemaNode {
  const name = node && ts.isTypeNode(node) ? getTypeName(node) : undefined;
  const message = name
    ? `Could not resolve the type "${name}".`
    : 'Could not resolve a type that is used here.';
  return handleUnsupported(ctx, node, 'UNRESOLVED_TYPE_REF', message);
}

function getTypeName(node: ts.TypeNode): string {
  return (ts.isTypeReferenceNode(node) ? node.typeName : node).getText();
}

function convertSymbol(ctx: ParseContext, flags: ts.TypeFlags): AnnotatedSchemaNode {
  // `v.symbol()` accepts every symbol, not only the unique one
  if (flags & ts.TypeFlags.UniqueESSymbol) ctx.current.hasUnverifiableType = true;
  return primitive('symbol');
}

export function createNonPrimitiveSchema(ctx: ParseContext): AnnotatedSchemaNode {
  ctx.current.isNarrowed = true;
  return createAnnotated({ kind: 'record', key: primitive('string'), value: primitive('unknown') });
}

function createTemplateLiteralSchema(
  type: ts.Type,
  ctx: ParseContext,
  origin: ts.Node | undefined,
): AnnotatedSchemaNode {
  const regex =
    type.flags & ts.TypeFlags.TemplateLiteral
      ? createTemplateLiteralRegex(type as ts.TemplateLiteralType)
      : undefined;
  if (regex) {
    warnApproximation(
      ctx,
      origin,
      'TEMPLATE_LITERAL_APPROX',
      'The format of a template literal type is checked, but the schema is typed as a string.',
    );
    return createAnnotated(primitive('string').node, {
      actions: [{ kind: 'regex', args: [regex] }],
    });
  }
  return handleUnsupported(
    ctx,
    origin,
    'UNSUPPORTED_TEMPLATE_LITERAL',
    `"${ctx.checker.typeToString(type)}" is only checked as a plain string.`,
    primitive('string'),
  );
}

function convertEnumMember(
  type: ts.Type,
  ctx: ParseContext,
  origin: ts.Node | undefined,
): AnnotatedSchemaNode {
  const member = type.getSymbol()?.declarations?.[0];
  if (member && ts.isEnumMember(member)) {
    const local = ctx.localDeclarations.get(member.parent.name.text);
    if (local?.statements.includes(member.parent)) {
      return createEnumMemberSchema(ctx, local, getEnumMemberName(member));
    }
  }
  const { value } = type as ts.LiteralType;
  if (typeof value === 'string') {
    warnApproximation(
      ctx,
      origin,
      'ENUM_TYPE_APPROX',
      'The enum is declared in another file, so its members are checked by value only.',
    );
  }
  return createAnnotated({ kind: 'literal', value: value as string | number });
}

export function getEnumMemberName(member: ts.EnumMember): string {
  return ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)
    ? member.name.text
    : member.name.getText();
}

function convertTuple(
  type: ts.TupleTypeReference,
  ctx: ParseContext,
  origin: ts.Node | undefined,
  convert: (type: ts.Type) => AnnotatedSchemaNode,
): AnnotatedSchemaNode {
  const { elementFlags } = type.target;
  const elements = ctx.checker.getTypeArguments(type).map((element, index) => ({
    schema: convert(element),
    flags: elementFlags[index]!,
  }));

  const restIndex = elements.findIndex(({ flags }) => flags & ts.ElementFlags.Variable);
  let node: SchemaNode;
  if (restIndex !== -1 && restIndex < elements.length - 1) {
    warnApproximation(
      ctx,
      origin,
      'TUPLE_REST_APPROX',
      'Valibot only supports a rest element at the end of a tuple; the order is not checked.',
    );
    node = { kind: 'array', item: createUnion(elements.map(({ schema }) => schema)) };
  } else {
    const items = elements
      .filter(({ flags }) => !(flags & ts.ElementFlags.Variable))
      .map(({ schema, flags }) => {
        if (!(flags & ts.ElementFlags.Optional)) return schema;
        return createOptionalTupleItem(ctx, withoutUndefined(schema));
      });
    const rest = elements[restIndex]?.schema;
    node = { kind: 'tuple', items, ...(rest ? { rest } : {}) };
  }

  const tuple = createAnnotated(node);
  return type.target.readonly ? markReadonly(ctx, tuple) : tuple;
}

export function createOptionalTupleItem(
  ctx: ParseContext,
  item: AnnotatedSchemaNode,
): AnnotatedSchemaNode {
  // Valibot types these as `T | undefined` at a fixed position, not as an element that may be
  // missing. With exact optional properties, that is not assignable to the source type at all.
  if (ctx.exactOptionalPropertyTypes) ctx.current.hasUnverifiableType = true;
  ctx.current.isNarrowed = true;
  return wrapOptionality(item, { isOptional: true, exactOptionalPropertyTypes: false });
}

/** Convert globals such as `Date`, `Map`, `URL`, or `Uint8Array` to a check of their class. */
function convertGlobalObject(
  type: ts.Type,
  ctx: ParseContext,
  origin: ts.Node | undefined,
  convert: (type: ts.Type) => AnnotatedSchemaNode,
): AnnotatedSchemaNode | undefined {
  const symbol = type.getSymbol();
  const isGlobal = symbol?.declarations?.some((d) => ctx.isGlobalTypesFile(d.getSourceFile()));
  if (!symbol || !isGlobal) return undefined;

  const name = symbol.getName();
  const typeArguments = () =>
    ctx.checker.getTypeArguments(type as ts.TypeReference).map((argument) => convert(argument));

  switch (name) {
    case 'Date':
      return primitive('date');
    case 'File':
      ctx.current.isNarrowed = true;
      return primitive('file');
    case 'Blob':
      ctx.current.isNarrowed = true;
      return primitive('blob');
    case 'Promise':
    case 'PromiseLike':
      return createPromiseSchema(ctx, origin);
    case 'Function':
      return createFunctionSchema(ctx, origin);
    case 'Set':
    case 'ReadonlySet': {
      const [value] = typeArguments();
      const set = createAnnotated({ kind: 'set', value: value! });
      return name === 'Set' ? set : markReadonly(ctx, set);
    }
    case 'Map':
    case 'ReadonlyMap': {
      const [key, value] = typeArguments();
      const map = createAnnotated({ kind: 'map', key: key!, value: value! });
      return name === 'Map' ? map : markReadonly(ctx, map);
    }
    default:
      break;
  }

  // Methods and other members have a symbol in these files too
  if (!(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) return undefined;
  if (NON_INSTANCE_GLOBALS.has(name)) return undefined;
  if (isGlobalClass(type, symbol, ctx)) {
    ctx.current.isNarrowed = true;
    return createAnnotated({ kind: 'instance', className: name });
  }
  if (symbol.flags & ts.SymbolFlags.Class) {
    return handleUnsupported(
      ctx,
      origin,
      'UNSUPPORTED_CLASS',
      `The class "${name}" is not available globally, so its instances are not checked.`,
    );
  }
  return undefined;
}

/** True when generated code can use `instanceof` with the class without importing it. */
function isGlobalClass(type: ts.Type, symbol: ts.Symbol, ctx: ParseContext): boolean {
  const { checker } = ctx;
  const { resolveName } = checker as unknown as {
    resolveName: (
      name: string,
      location: undefined,
      meaning: ts.SymbolFlags,
      excludeGlobals: boolean,
    ) => ts.Symbol | undefined;
  };
  const value = resolveName(symbol.getName(), undefined, ts.SymbolFlags.Value, false);
  if (!value) return false;
  // Namespace-like objects such as `Math` have no instances
  if (checker.getTypeOfSymbol(value).getConstructSignatures().length === 0) return false;
  // Node.js modules export some globals again, such as `URL` from `node:url`
  const instance = checker.getDeclaredTypeOfSymbol(value);
  return value === symbol || checker.isTypeAssignableTo(type, instance);
}

/** Convert any object-like type, including intersections, to one flat object schema. */
export function convertObjectProperties(
  type: ts.Type,
  ctx: ParseContext,
  origin: ts.Node | undefined,
  path: readonly ts.Type[] = [type],
  mode: ParseContext['objectMode'] = ctx.objectMode,
): AnnotatedSchemaNode {
  const { checker } = ctx;
  const properties = type.getProperties();
  const indexInfos = checker.getIndexInfosOfType(type);

  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) {
    if (properties.length === 0) return createFunctionSchema(ctx, origin);
    warnCallSignature(ctx, origin);
  }

  const entries: ObjectPropertyNode[] = [];
  for (const property of properties) {
    const name = property.getName();
    const declaration = property.valueDeclaration ?? property.declarations?.[0];

    if (name.startsWith('__@')) {
      warnSymbolKey(ctx, declaration ?? origin);
      continue;
    }
    const modifiers = declaration ? ts.getCombinedModifierFlags(declaration) : 0;
    const isPrivateName =
      declaration && ts.getNameOfDeclaration(declaration)?.kind === ts.SyntaxKind.PrivateIdentifier;
    if (isPrivateName || modifiers & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) {
      warnPrivateMember(ctx, declaration, name);
      continue;
    }

    const propertyType = checker.getTypeOfSymbol(property);
    const isOptional = Boolean(property.flags & ts.SymbolFlags.Optional);
    let schema = convertTsType(propertyType, ctx, declaration ?? origin, path);

    const hasJSDoc = declaration && ts.isPropertySignature(declaration);
    const jsdoc = hasJSDoc ? parseJSDoc(declaration) : undefined;
    if (jsdoc) applyJSDoc(schema, jsdoc, propertyType, ctx, declaration!);

    if (
      isOptional &&
      !(ctx.exactOptionalPropertyTypes && hasExplicitUndefined(propertyType, checker))
    ) {
      // An exact optional `never` is only known by its missing value
      const isMissing = ctx.exactOptionalPropertyTypes && isPrimitive(schema, 'undefined');
      schema = isMissing ? primitive('never') : withoutUndefined(schema);
    }

    entries.push(
      createProperty(ctx, {
        name,
        schema,
        type: propertyType,
        isOptional,
        isReadonly: Boolean(modifiers & ts.ModifierFlags.Readonly),
        comment: jsdoc?.comment,
        defaultValue: jsdoc && resolveDefault(jsdoc, propertyType, ctx, declaration!),
      }),
    );
  }

  const rest = createIndexSchema(
    indexInfos.map((info) => ({
      keyType: info.keyType,
      schema: convertTsType(info.type, ctx, info.declaration ?? origin, path),
    })),
    ctx,
    origin,
  );
  return createObject(entries, rest, mode);
}

function warnPrivateMember(ctx: ParseContext, node: ts.Node | undefined, name: string): void {
  const message = `The non-public class member "${name}" is not checked.`;
  warnApproximation(ctx, node, 'CLASS_TYPE_APPROX', message);
}

export function warnCallSignature(ctx: ParseContext, node: ts.Node | undefined): void {
  warnApproximation(
    ctx,
    node,
    'CALL_SIGNATURE_IGNORED',
    'Valibot cannot check callable objects; only their properties are checked.',
  );
}

export function warnSymbolKey(ctx: ParseContext, node: ts.Node | undefined): void {
  warnApproximation(
    ctx,
    node,
    'SYMBOL_KEY_IGNORED',
    'Properties with symbol keys are not checked.',
  );
}

export function createProperty(
  ctx: ParseContext,
  property: {
    name: string;
    schema: AnnotatedSchemaNode;
    type: ts.Type;
    isOptional: boolean;
    isReadonly: boolean;
    comment?: string | undefined;
    defaultValue?: DefaultValue | undefined;
  },
): ObjectPropertyNode {
  const { name, isOptional, isReadonly, comment, defaultValue } = property;
  const schema = wrapOptionality(property.schema, {
    isOptional,
    exactOptionalPropertyTypes: ctx.exactOptionalPropertyTypes,
    ...(defaultValue ? { defaultValue } : {}),
  });
  if (defaultValue) ctx.current.hasDefault = true;
  // Valibot makes an `unknown` property optional in the output, even with a default
  if (defaultValue && property.type.flags & ts.TypeFlags.Unknown) {
    ctx.current.hasUnverifiableType = true;
  }
  if (isReadonly) {
    const effect = getReadonlyEffect(property.type, ctx);
    if (effect !== 'changes-value') markReadonly(ctx, schema);
    if (effect !== 'exact') ctx.current.hasLooseReadonly = true;
  }
  return {
    name,
    optional: isOptional,
    readonly: isReadonly,
    schema,
    ...(comment ? { comment } : {}),
  };
}

/**
 * `v.readonly()` marks the property as readonly, but it also makes the value itself `Readonly`.
 * That is harmless for plain objects, and wrong for arrays, maps, functions, and others.
 */
function getReadonlyEffect(
  type: ts.Type,
  ctx: ParseContext,
): 'exact' | 'readonly-object' | 'changes-value' {
  if (type.isUnion()) {
    const effects = new Set(type.types.map((part) => getReadonlyEffect(part, ctx)));
    if (effects.has('changes-value')) return 'changes-value';
    return effects.has('readonly-object') ? 'readonly-object' : 'exact';
  }
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return 'changes-value';
  if (type.flags & ts.TypeFlags.NonPrimitive) return 'readonly-object';
  if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return 'exact';
  const isDate = type.getSymbol()?.getName() === 'Date';
  return isDate || canMerge(type, ctx) ? 'readonly-object' : 'changes-value';
}

/** Merge index signatures into one value schema, since object keys are strings at runtime. */
export function createIndexSchema(
  signatures: { keyType: ts.Type; schema: AnnotatedSchemaNode }[],
  ctx: ParseContext,
  node: ts.Node | undefined,
): AnnotatedSchemaNode | undefined {
  const hasKeys = (type: ts.Type, flags: ts.TypeFlags) =>
    (type.isUnion() ? type.types : [type]).some((part) => part.flags & flags);

  const checked = signatures.filter(({ keyType }) => hasKeys(keyType, ~ts.TypeFlags.ESSymbolLike));
  if (checked.length < signatures.length) warnSymbolKey(ctx, node);
  if (checked.length === 0) return undefined;

  const stringSignature = checked.find(({ keyType }) => hasKeys(keyType, ts.TypeFlags.String));
  if (!checked.every(({ keyType }) => hasKeys(keyType, ts.TypeFlags.String))) {
    ctx.current.isNarrowed = true;
    warn(
      ctx,
      node,
      'INDEX_KEY_APPROX',
      'Number and template literal keys are not checked, because object keys are strings at runtime.',
    );
  }
  return stringSignature?.schema ?? createUnion(checked.map(({ schema }) => schema));
}

export function createObject(
  entries: ObjectPropertyNode[],
  rest: AnnotatedSchemaNode | undefined,
  mode: ParseContext['objectMode'],
): AnnotatedSchemaNode {
  if (entries.length === 0 && rest) {
    return createAnnotated({ kind: 'record', key: primitive('string'), value: rest });
  }
  return createAnnotated({ kind: 'object', mode, entries, ...(rest ? { rest } : {}) });
}

/** Build a union, flattening nested unions and removing duplicate members. */
export function createUnion(options: AnnotatedSchemaNode[]): AnnotatedSchemaNode {
  const flat = options.flatMap((option) =>
    option.node.kind === 'union' && option.actions.length === 0 && !option.metadata
      ? option.node.options
      : [option],
  );

  const seen = new Set<string>();
  const unique = flat.filter((option) => {
    const key = getUnionKey(option);
    if (key === undefined) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (seen.has('literal:boolean:true') && seen.has('literal:boolean:false')) {
    const index = unique.findIndex(isBooleanLiteral);
    unique[index] = primitive('boolean');
    const rest = unique.filter((option) => !isBooleanLiteral(option));
    return rest.length === 1 ? rest[0]! : createAnnotated({ kind: 'union', options: rest });
  }
  return unique.length === 1 ? unique[0]! : createAnnotated({ kind: 'union', options: unique });
}

function isBooleanLiteral({ node }: AnnotatedSchemaNode): boolean {
  return node.kind === 'literal' && typeof node.value === 'boolean';
}

function getUnionKey({ node, actions, metadata }: AnnotatedSchemaNode): string | undefined {
  if (actions.length > 0 || metadata) return undefined;
  if (node.kind === 'primitive') return `primitive:${node.type}`;
  if (node.kind === 'literal') {
    if (node.enumRef) return `enum:${node.enumRef.enumName}.${node.enumRef.memberName}`;
    return `literal:${typeof node.value}:${node.value}`;
  }
  return undefined;
}

function withoutUndefined(schema: AnnotatedSchemaNode): AnnotatedSchemaNode {
  if (schema.node.kind !== 'union') return schema;
  const options = schema.node.options.filter((option) => !isPrimitive(option, 'undefined'));
  if (options.length === 0) return schema;
  if (options.length > 1) return { ...schema, node: { ...schema.node, options } };
  const [option] = options;
  return {
    ...option!,
    actions: [...option!.actions, ...schema.actions],
    ...(schema.metadata ? { metadata: { ...option!.metadata, ...schema.metadata } } : {}),
  };
}

function hasExplicitUndefined(type: ts.Type, checker: ts.TypeChecker): boolean {
  const undefinedType = checker.getUndefinedType();
  return type.isUnion() ? type.types.includes(undefinedType) : type === undefinedType;
}
