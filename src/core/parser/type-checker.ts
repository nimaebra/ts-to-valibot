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
    const { negative, base10Value } = (type as ts.BigIntLiteralType).value;
    return createAnnotated({
      kind: 'literal',
      value: BigInt(`${negative ? '-' : ''}${base10Value}`),
    });
  }
  if (flags & (ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) {
    return createTemplateLiteralSchema(type, ctx, origin);
  }
  return undefined;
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

  if (symbol.flags & ts.SymbolFlags.Value && !NON_INSTANCE_GLOBALS.has(name)) {
    ctx.current.isNarrowed = true;
    return createAnnotated({ kind: 'instance', className: name });
  }
  return undefined;
}

/** Convert any object-like type, including intersections, to one flat object schema. */
export function convertObjectProperties(
  type: ts.Type,
  ctx: ParseContext,
  origin: ts.Node | undefined,
  path: readonly ts.Type[] = [type],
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

    if (
      isOptional &&
      !(ctx.exactOptionalPropertyTypes && hasExplicitUndefined(propertyType, checker))
    ) {
      schema = withoutUndefined(schema);
    }

    const hasJSDoc = declaration && ts.isPropertySignature(declaration);
    const jsdoc = hasJSDoc ? parseJSDoc(declaration) : undefined;
    if (jsdoc) applyJSDoc(schema, jsdoc, propertyType, ctx, declaration!);

    entries.push(
      createProperty(ctx, {
        name,
        schema,
        isOptional,
        isReadonly: Boolean(modifiers & ts.ModifierFlags.Readonly),
        comment: jsdoc?.comment,
        defaultValue: jsdoc && resolveDefault(jsdoc, propertyType, ctx, declaration!),
      }),
    );
  }

  const rest = createIndexSchema(
    indexInfos.map((info) => ({
      isString: Boolean(info.keyType.flags & ts.TypeFlags.String),
      schema: convertTsType(info.type, ctx, info.declaration ?? origin, path),
    })),
    ctx,
    origin,
  );
  return createObject(entries, rest, ctx.objectMode);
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
  if (isReadonly) markReadonly(ctx, schema);
  return {
    name,
    optional: isOptional,
    readonly: isReadonly,
    schema,
    ...(comment ? { comment } : {}),
  };
}

/** Merge index signatures into one value schema, since object keys are strings at runtime. */
export function createIndexSchema(
  signatures: { isString: boolean; schema: AnnotatedSchemaNode }[],
  ctx: ParseContext,
  node: ts.Node | undefined,
): AnnotatedSchemaNode | undefined {
  if (signatures.length === 0) return undefined;
  if (!signatures.every(({ isString }) => isString)) {
    ctx.current.isNarrowed = true;
    warn(
      ctx,
      node,
      'INDEX_KEY_APPROX',
      'Number and template literal keys are not checked, because object keys are strings at runtime.',
    );
  }
  const stringSignature = signatures.find(({ isString }) => isString);
  return stringSignature?.schema ?? createUnion(signatures.map(({ schema }) => schema));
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
  return options.length === 1 ? options[0]! : { ...schema, node: { ...schema.node, options } };
}

function hasExplicitUndefined(type: ts.Type, checker: ts.TypeChecker): boolean {
  const undefinedType = checker.getUndefinedType();
  return type.isUnion() ? type.types.includes(undefinedType) : type === undefinedType;
}
