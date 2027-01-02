import ts from 'typescript';
import { type AnnotatedSchemaNode, createAnnotated, primitive } from '../ir';
import type { ObjectPropertyNode, RefNode } from '../ir';
import { applyJSDoc, applyMetadata, resolveDefault } from './apply-jsdoc';
import {
  type ParseContext,
  createEnumMemberSchema,
  createFunctionSchema,
  markReadonly,
  warn,
} from './context';
import { peelNullish } from './optionality';
import { parseJSDoc } from './parse-jsdoc';
import {
  convertTsType,
  createBrandedSchema,
  createIndexSchema,
  createNonPrimitiveSchema,
  createObject,
  createOptionalTupleItem,
  createProperty,
  createUnion,
  createUnresolvedSchema,
  isPrimitiveType,
  isUnresolved,
  mergeIntersection,
  warnCallSignature,
  warnSymbolKey,
} from './type-checker';

/** Convert type syntax to IR, keeping references to named declarations where possible. */
export function parseTypeNode(typeNode: ts.TypeNode, ctx: ParseContext): AnnotatedSchemaNode {
  switch (typeNode.kind) {
    case ts.SyntaxKind.StringKeyword:
      return primitive('string');
    case ts.SyntaxKind.NumberKeyword:
      return primitive('number');
    case ts.SyntaxKind.BooleanKeyword:
      return primitive('boolean');
    case ts.SyntaxKind.BigIntKeyword:
      return primitive('bigint');
    case ts.SyntaxKind.SymbolKeyword:
      return primitive('symbol');
    case ts.SyntaxKind.UndefinedKeyword:
      return primitive('undefined');
    case ts.SyntaxKind.VoidKeyword:
      return primitive('void');
    case ts.SyntaxKind.AnyKeyword:
      return primitive('any');
    case ts.SyntaxKind.UnknownKeyword:
      return primitive('unknown');
    case ts.SyntaxKind.NeverKeyword:
      return primitive('never');
    case ts.SyntaxKind.ObjectKeyword:
      warn(
        ctx,
        typeNode,
        'OBJECT_TYPE_APPROX',
        'Every "object" is checked as a record, so arrays and class instances are copied to plain objects.',
      );
      return createNonPrimitiveSchema(ctx);
    default:
      break;
  }

  if (ts.isParenthesizedTypeNode(typeNode)) return parseTypeNode(typeNode.type, ctx);
  if (ts.isFunctionTypeNode(typeNode) || ts.isConstructorTypeNode(typeNode)) {
    return createFunctionSchema(ctx, typeNode);
  }
  if (ts.isArrayTypeNode(typeNode)) {
    return createAnnotated({ kind: 'array', item: parseTypeNode(typeNode.elementType, ctx) });
  }
  if (ts.isTypeOperatorNode(typeNode) && typeNode.operator === ts.SyntaxKind.ReadonlyKeyword) {
    return markReadonly(ctx, parseTypeNode(typeNode.type, ctx));
  }
  if (ts.isTupleTypeNode(typeNode)) return parseTuple(typeNode, ctx);
  if (ts.isTypeLiteralNode(typeNode) && typeNode.members.length === 0) {
    const message = 'The type "{}" is checked as an object, so other values are rejected.';
    warn(ctx, typeNode, 'OBJECT_TYPE_APPROX', message);
  }
  if (ts.isTypeLiteralNode(typeNode)) return parseMembers(typeNode.members, ctx, ctx.objectMode);
  if (ts.isUnionTypeNode(typeNode)) {
    return createUnion(typeNode.types.map((part) => parseTypeNode(part, ctx)));
  }
  if (ts.isIntersectionTypeNode(typeNode)) return parseIntersection(typeNode, ctx);
  if (ts.isTypeReferenceNode(typeNode)) return parseTypeReference(typeNode, ctx);

  // Literals, template literals, keyof, typeof, indexed access, mapped, conditional, and import types
  return resolveWithChecker(typeNode, ctx);
}

function resolveWithChecker(typeNode: ts.TypeNode, ctx: ParseContext): AnnotatedSchemaNode {
  return convertTsType(ctx.checker.getTypeFromTypeNode(typeNode), ctx, typeNode);
}

function parseIntersection(
  typeNode: ts.IntersectionTypeNode,
  ctx: ParseContext,
): AnnotatedSchemaNode {
  const type = ctx.checker.getTypeFromTypeNode(typeNode);
  if (type.flags & ts.TypeFlags.Never) return primitive('never');

  const parts = typeNode.types.map((part) => ({
    part,
    type: ctx.checker.getTypeFromTypeNode(part),
  }));
  const primitives = parts.filter(({ type: partType }) => isPrimitiveType(partType));
  if (primitives.length > 0) {
    return createBrandedSchema(ctx, typeNode, parseTypeNode(primitives[0]!.part, ctx));
  }

  const partTypes = parts.map(({ type: partType }) => partType);
  const merged = mergeIntersection(type, ctx, typeNode, undefined, partTypes);
  if (merged) return merged;
  return createAnnotated({
    kind: 'intersection',
    options: typeNode.types.map((part) => parseTypeNode(part, ctx)),
  });
}

function parseTuple(node: ts.TupleTypeNode, ctx: ParseContext): AnnotatedSchemaNode {
  const elements = node.elements.map((element) => {
    if (ts.isNamedTupleMember(element)) {
      return {
        type: element.type,
        isRest: Boolean(element.dotDotDotToken),
        isOptional: Boolean(element.questionToken),
      };
    }
    if (ts.isRestTypeNode(element)) return { type: element.type, isRest: true, isOptional: false };
    if (ts.isOptionalTypeNode(element)) {
      return { type: element.type, isRest: false, isOptional: true };
    }
    return { type: element, isRest: false, isOptional: false };
  });

  const restIndex = elements.findIndex(({ isRest }) => isRest);
  const restType = elements[restIndex]?.type;
  const hasSimpleRest =
    restIndex === elements.length - 1 && restType && ts.isArrayTypeNode(restType);
  // Spread tuples and rest elements that aren't last need the resolved type
  if (restIndex !== -1 && !hasSimpleRest) return resolveWithChecker(node, ctx);

  const items = elements
    .filter(({ isRest }) => !isRest)
    .map(({ type, isOptional }) => {
      const item = parseTypeNode(type, ctx);
      return isOptional ? createOptionalTupleItem(ctx, item) : item;
    });
  const rest = hasSimpleRest ? parseTypeNode(restType.elementType, ctx) : undefined;
  return createAnnotated({ kind: 'tuple', items, ...(rest ? { rest } : {}) });
}

/** Parse the members of an interface or object type literal. */
export function parseMembers(
  members: readonly ts.TypeElement[],
  ctx: ParseContext,
  mode: ParseContext['objectMode'],
): AnnotatedSchemaNode {
  // Merged interfaces and method overloads can repeat a key
  const entries = new Map<string, ObjectPropertyNode>();
  const indexSignatures: { keyType: ts.Type; schema: AnnotatedSchemaNode }[] = [];
  let callSignature: ts.TypeElement | undefined;

  for (const member of members) {
    if (ts.isIndexSignatureDeclaration(member)) {
      indexSignatures.push({
        keyType: ctx.checker.getTypeAtLocation(member.parameters[0]!),
        schema: parseTypeNode(member.type, ctx),
      });
      continue;
    }
    if (ts.isCallSignatureDeclaration(member) || ts.isConstructSignatureDeclaration(member)) {
      callSignature = member;
      continue;
    }
    if (!member.name || ts.isSetAccessorDeclaration(member)) continue;

    const name = getPropertyName(member.name);
    if (name === undefined) {
      warnSymbolKey(ctx, member);
      continue;
    }
    if (!entries.has(name)) entries.set(name, parseMember(member, name, ctx));
  }

  if (callSignature) {
    if (entries.size === 0) return createFunctionSchema(ctx, callSignature);
    warnCallSignature(ctx, callSignature);
  }
  const rest = createIndexSchema(indexSignatures, ctx, members[0]);
  return createObject([...entries.values()], rest, mode);
}

function parseMember(member: ts.TypeElement, name: string, ctx: ParseContext): ObjectPropertyNode {
  const isOptional = Boolean(member.questionToken);
  const jsdoc = parseJSDoc(member);

  if (ts.isMethodSignature(member)) {
    const schema = createFunctionSchema(ctx, member);
    const type = ctx.checker.getTypeAtLocation(member);
    applyMetadata(schema, jsdoc, type, ctx, member);
    return createProperty(ctx, {
      name,
      schema,
      type,
      isOptional,
      isReadonly: false,
      comment: jsdoc.comment,
    });
  }

  const typeNode = (member as ts.PropertySignature | ts.GetAccessorDeclaration).type;
  const type = typeNode ? ctx.checker.getTypeFromTypeNode(typeNode) : ctx.checker.getAnyType();
  const schema = typeNode ? parseTypeNode(typeNode, ctx) : primitive('any');
  applyJSDoc(schema, jsdoc, type, ctx, member);

  return createProperty(ctx, {
    name,
    schema,
    type,
    isOptional,
    isReadonly: hasModifier(member, ts.SyntaxKind.ReadonlyKeyword),
    comment: jsdoc.comment,
    defaultValue: resolveDefault(jsdoc, type, ctx, member),
  });
}

export function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((m) => m.kind === kind));
}

function getPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isComputedPropertyName(name)) {
    const { expression } = name;
    return ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression)
      ? expression.text
      : undefined;
  }
  return name.text;
}

function parseTypeReference(
  typeNode: ts.TypeReferenceNode,
  ctx: ParseContext,
): AnnotatedSchemaNode {
  if (ts.isQualifiedName(typeNode.typeName)) {
    const { left, right } = typeNode.typeName;
    const declaration = ts.isIdentifier(left) ? ctx.localDeclarations.get(left.text) : undefined;
    if (declaration?.enumValues.has(right.text)) {
      return createEnumMemberSchema(ctx, declaration, right.text);
    }
    return resolveWithChecker(typeNode, ctx);
  }

  const name = typeNode.typeName.text;
  const typeArgs = typeNode.typeArguments ?? [];

  const reference = typeArgs.length === 0 ? createReference(name, ctx) : undefined;
  if (reference) return createAnnotated(reference);

  // Built-ins apply only when the name isn't shadowed by a local or imported type
  if (!ctx.localDeclarations.has(name) && !ctx.externalImports.has(name)) {
    const builtIn = parseBuiltInReference(name, typeArgs, typeNode, ctx);
    if (builtIn) return builtIn;
  }

  const type = ctx.checker.getTypeFromTypeNode(typeNode);
  if (isUnresolved(type)) return createUnresolvedSchema(ctx, typeNode);
  return convertTsType(type, ctx, typeNode);
}

/** Reference a local declaration or an import that has a generated schema. */
export function createReference(name: string, ctx: ParseContext): RefNode | undefined {
  const declaration = ctx.localDeclarations.get(name);
  if (declaration) {
    if (declaration.isGeneric) return undefined;
    ctx.current.dependencies.add(name);
    return { kind: 'ref', targetName: name };
  }
  const external = ctx.externalImports.get(name);
  if (!external?.resolvedSchemaModule) return undefined;
  return {
    kind: 'ref',
    targetName: external.importedName,
    externalModule: external.resolvedSchemaModule,
    ...(external.resolvedSchemaName ? { externalSchemaName: external.resolvedSchemaName } : {}),
  };
}

function parseBuiltInReference(
  name: string,
  typeArgs: readonly ts.TypeNode[],
  typeNode: ts.TypeReferenceNode,
  ctx: ParseContext,
): AnnotatedSchemaNode | undefined {
  const [first, second] = typeArgs;
  if (!first) return undefined;

  switch (name) {
    case 'Array':
      return createAnnotated({ kind: 'array', item: parseTypeNode(first, ctx) });
    case 'ReadonlyArray':
      return markReadonly(ctx, createAnnotated({ kind: 'array', item: parseTypeNode(first, ctx) }));
    case 'Set':
      return createAnnotated({ kind: 'set', value: parseTypeNode(first, ctx) });
    case 'Map':
      if (!second) return undefined;
      return createAnnotated({
        kind: 'map',
        key: parseTypeNode(first, ctx),
        value: parseTypeNode(second, ctx),
      });
    case 'Readonly':
      return markReadonly(ctx, parseTypeNode(first, ctx));
    case 'NonNullable': {
      const type = ctx.checker.getTypeFromTypeNode(typeNode);
      if (type.flags & ts.TypeFlags.Never) return primitive('never');
      const { inner, hasNull, hasUndefined } = peelNullish(parseTypeNode(first, ctx));
      const isUnknown = ctx.checker.getTypeFromTypeNode(first).flags & ts.TypeFlags.Unknown;
      // Valibot types this as `unknown` without `null`, which TypeScript writes as `{}`
      if (isUnknown) ctx.current.hasUnverifiableType = true;
      else if (hasNull || hasUndefined || inner.node.kind !== 'ref') return inner;
      return createAnnotated({ kind: 'wrapper', wrapper: 'nonNullish', inner });
    }
    case 'Partial':
    case 'Required':
      // `v.partial` can't express exact optional keys, and neither works on unions
      if (ctx.exactOptionalPropertyTypes || !isPlainObject(first, ctx)) return undefined;
      // `v.required` would reject `undefined` for these too
      if (name === 'Required' && hasRequiredUndefined(first, ctx)) return undefined;
      return createAnnotated({
        kind: 'utility',
        op: name === 'Partial' ? 'partial' : 'required',
        target: parseTypeNode(first, ctx),
      });
    case 'Pick':
    case 'Omit': {
      if (!second || !isPlainObject(first, ctx)) return undefined;
      const properties = ctx.checker.getTypeFromTypeNode(first).getProperties();
      const names = new Set(properties.map((property) => property.getName()));
      const keys = getLiteralKeys(second, ctx)?.filter((key) => names.has(key));
      if (!keys?.length) return undefined;
      return createAnnotated({
        kind: 'utility',
        op: name === 'Pick' ? 'pick' : 'omit',
        target: parseTypeNode(first, ctx),
        keys,
      });
    }
    case 'Record':
      return second && parseRecord(first, second, typeNode, ctx);
    default:
      return undefined;
  }
}

function parseRecord(
  keyNode: ts.TypeNode,
  valueNode: ts.TypeNode,
  typeNode: ts.TypeNode,
  ctx: ParseContext,
): AnnotatedSchemaNode {
  // `v.record` treats literal keys as optional, so finite records become objects
  const keys = getLiteralKeys(keyNode, ctx);
  if (keys) {
    const entries = keys.map((name) => ({
      name,
      optional: false,
      readonly: false,
      schema: parseTypeNode(valueNode, ctx),
    }));
    return createObject(entries, undefined, ctx.objectMode);
  }

  const keyType = ctx.checker.getTypeFromTypeNode(keyNode);
  const value = parseTypeNode(valueNode, ctx);
  if (keyType.flags & ts.TypeFlags.String) {
    return createAnnotated({ kind: 'record', key: parseTypeNode(keyNode, ctx), value });
  }
  const rest = createIndexSchema([{ keyType, schema: value }], ctx, typeNode);
  return createObject([], rest, ctx.objectMode);
}

/** True when a property must be present but can be `undefined`. */
function hasRequiredUndefined(node: ts.TypeNode, ctx: ParseContext): boolean {
  const properties = ctx.checker.getTypeFromTypeNode(node).getProperties();
  return properties.some((property) => {
    if (property.flags & ts.SymbolFlags.Optional) return false;
    const type = ctx.checker.getTypeOfSymbol(property);
    const parts = type.isUnion() ? type.types : [type];
    return parts.some((part) => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Unknown));
  });
}

/** True for object types with known properties and no index signature. */
function isPlainObject(node: ts.TypeNode, ctx: ParseContext): boolean {
  // The schema of an imported type may not have entries
  const name = ts.isTypeReferenceNode(node) ? node.typeName.getText() : '';
  const external = ctx.externalImports.get(name);
  if (external?.resolvedSchemaModule && !external.isObject) return false;

  const type = ctx.checker.getTypeFromTypeNode(node);
  const isGlobal = type
    .getSymbol()
    ?.declarations?.some((declaration) => ctx.isGlobalTypesFile(declaration.getSourceFile()));
  return (
    !(isGlobal && type.getSymbol()!.flags & ts.SymbolFlags.Value) &&
    Boolean(type.flags & ts.TypeFlags.Object) &&
    !ctx.checker.isArrayType(type) &&
    !ctx.checker.isTupleType(type) &&
    type.getProperties().length > 0 &&
    ctx.checker.getIndexInfosOfType(type).length === 0
  );
}

/** Return the property names of a key type made only of string and number literals. */
function getLiteralKeys(node: ts.TypeNode, ctx: ParseContext): string[] | undefined {
  const type = ctx.checker.getTypeFromTypeNode(node);
  const keys: string[] = [];
  for (const part of type.isUnion() ? type.types : [type]) {
    if (!part.isStringLiteral() && !part.isNumberLiteral()) return undefined;
    keys.push(String(part.value));
  }
  return keys;
}
