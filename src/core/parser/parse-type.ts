import ts from 'typescript';
import { createDiagnostic, getNodeLocation } from '../diagnostics';
import {
  type AnnotatedSchemaNode,
  type ExternalImportInfo,
  type ObjectPropertyNode,
  type PipeActionNode,
  type SchemaNode,
  createAnnotated,
} from '../ir';
import type { Diagnostic, ObjectMode, UnsupportedFallback } from '../types';
import { parseJSDoc } from './parse-jsdoc';
import { convertTsTypeToSchema } from './type-checker';

export interface ParseContext {
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
  objectMode: ObjectMode;
  exactOptionalPropertyTypes: boolean;
  unsupportedFallback: UnsupportedFallback;
  /** Declarations known inside this file (for resolving local refs & enums) */
  localDeclarations: Map<string, { kind: 'type' | 'interface' | 'enum' | 'constEnum' }>;
  /** Map from enum name to its member name -> literal value (for const enums / member access) */
  enumValues: Map<string, Map<string, string | number>>;
  /** Imported symbols from external files */
  externalImports: Map<string, ExternalImportInfo>;
  warnings: Diagnostic[];
  errors: Diagnostic[];
  /** Mutable set of dependencies collected for the declaration currently being parsed */
  currentDependencies: Set<string>;
  /** Mutable flags for the declaration currently being parsed */
  currentHasUnverifiableType: boolean;
  currentHasDefault: boolean;
  currentHasReadonly: boolean;
  currentHasOptionalTuple?: boolean;
}

export function parseTypeNode(typeNode: ts.TypeNode, ctx: ParseContext): AnnotatedSchemaNode {
  // Unwrap parenthesized types
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return parseTypeNode(typeNode.type, ctx);
  }

  // Primitives
  switch (typeNode.kind) {
    case ts.SyntaxKind.StringKeyword:
      return createAnnotated({ kind: 'primitive', type: 'string' });
    case ts.SyntaxKind.NumberKeyword:
      return createAnnotated({ kind: 'primitive', type: 'number' });
    case ts.SyntaxKind.BooleanKeyword:
      return createAnnotated({ kind: 'primitive', type: 'boolean' });
    case ts.SyntaxKind.BigIntKeyword:
      return createAnnotated({ kind: 'primitive', type: 'bigint' });
    case ts.SyntaxKind.SymbolKeyword:
      return createAnnotated({ kind: 'primitive', type: 'symbol' });
    case ts.SyntaxKind.UndefinedKeyword:
      return createAnnotated({ kind: 'primitive', type: 'undefined' });
    case ts.SyntaxKind.NullKeyword:
      return createAnnotated({ kind: 'primitive', type: 'null' });
    case ts.SyntaxKind.VoidKeyword:
      return createAnnotated({ kind: 'primitive', type: 'void' });
    case ts.SyntaxKind.AnyKeyword:
      return createAnnotated({ kind: 'primitive', type: 'any' });
    case ts.SyntaxKind.UnknownKeyword:
      return createAnnotated({ kind: 'primitive', type: 'unknown' });
    case ts.SyntaxKind.NeverKeyword:
      return createAnnotated({ kind: 'primitive', type: 'never' });
    case ts.SyntaxKind.ObjectKeyword:
      return createAnnotated({
        kind: 'record',
        key: createAnnotated({ kind: 'primitive', type: 'string' }),
        value: createAnnotated({ kind: 'primitive', type: 'unknown' }),
      });
    default:
      break;
  }

  // Literal types
  if (ts.isLiteralTypeNode(typeNode)) {
    return parseLiteralTypeNode(typeNode);
  }

  // No-substitution template literal type e.g. `foo`
  if (ts.isTemplateLiteralTypeNode(typeNode)) {
    return handleUnsupported(
      typeNode,
      ctx,
      'UNSUPPORTED_TEMPLATE_LITERAL',
      'Template literal types are not directly supported and fell back.',
    );
  }

  // Function type
  if (ts.isFunctionTypeNode(typeNode) || ts.isConstructorTypeNode(typeNode)) {
    ctx.currentHasUnverifiableType = true;
    ctx.warnings.push(
      createDiagnostic(
        'warning',
        'FUNCTION_TYPE_APPROX',
        'Function type parameters and return type are not runtime-checked; emitted v.function().',
        getNodeLocation(typeNode, ctx.sourceFile),
      ),
    );
    return createAnnotated({ kind: 'primitive', type: 'function' });
  }

  // Array type `T[]`
  if (ts.isArrayTypeNode(typeNode)) {
    return createAnnotated({
      kind: 'array',
      item: parseTypeNode(typeNode.elementType, ctx),
    });
  }

  // TypeOperator: `readonly T`, `keyof T`, `unique symbol`
  if (ts.isTypeOperatorNode(typeNode)) {
    if (typeNode.operator === ts.SyntaxKind.ReadonlyKeyword) {
      const inner = parseTypeNode(typeNode.type, ctx);
      inner.actions.push({ kind: 'readonly' });
      ctx.currentHasReadonly = true;
      return inner;
    }
    if (typeNode.operator === ts.SyntaxKind.KeyOfKeyword) {
      const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
      return convertTsTypeToSchema(tsType, ctx, typeNode);
    }
    if (typeNode.operator === ts.SyntaxKind.UniqueKeyword) {
      return createAnnotated({ kind: 'primitive', type: 'symbol' });
    }
  }

  // Tuple type `[A, B?, ...C[]]`
  if (ts.isTupleTypeNode(typeNode)) {
    return parseTupleTypeNode(typeNode, ctx);
  }

  // Object type literal `{ a: string }`
  if (ts.isTypeLiteralNode(typeNode)) {
    return parseObjectMembers(typeNode.members, ctx, ctx.objectMode);
  }

  // Union type `A | B`
  if (ts.isUnionTypeNode(typeNode)) {
    return parseUnionTypeNode(typeNode, ctx);
  }

  // Intersection type `A & B`
  if (ts.isIntersectionTypeNode(typeNode)) {
    const options = typeNode.types.map((t) => parseTypeNode(t, ctx));
    return createAnnotated({ kind: 'intersection', options });
  }

  // Type reference `Foo`, `Array<T>`, `Partial<T>`, `Role.Admin`, etc.
  if (ts.isTypeReferenceNode(typeNode)) {
    return parseTypeReferenceNode(typeNode, ctx);
  }

  // Indexed access `T['k']` or `typeof foo` or conditional/mapped types -> TypeChecker fallback or warning
  if (ts.isIndexedAccessTypeNode(typeNode) || ts.isTypeQueryNode(typeNode)) {
    const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
    return convertTsTypeToSchema(tsType, ctx, typeNode);
  }

  if (ts.isConditionalTypeNode(typeNode) || ts.isMappedTypeNode(typeNode)) {
    return handleUnsupported(
      typeNode,
      ctx,
      'UNSUPPORTED_COMPLEX_TYPE',
      `${ts.SyntaxKind[typeNode.kind]} is not directly supported and fell back.`,
    );
  }

  return handleUnsupported(
    typeNode,
    ctx,
    'UNSUPPORTED_TYPE_NODE',
    `Unsupported TypeScript type syntax (${ts.SyntaxKind[typeNode.kind]}).`,
  );
}

function parseLiteralTypeNode(node: ts.LiteralTypeNode): AnnotatedSchemaNode {
  const lit = node.literal;
  if (lit.kind === ts.SyntaxKind.NullKeyword) {
    return createAnnotated({ kind: 'primitive', type: 'null' });
  }
  if (lit.kind === ts.SyntaxKind.TrueKeyword) {
    return createAnnotated({ kind: 'literal', value: true });
  }
  if (lit.kind === ts.SyntaxKind.FalseKeyword) {
    return createAnnotated({ kind: 'literal', value: false });
  }
  if (ts.isStringLiteral(lit) || ts.isNoSubstitutionTemplateLiteral(lit)) {
    return createAnnotated({ kind: 'literal', value: lit.text });
  }
  if (ts.isNumericLiteral(lit)) {
    return createAnnotated({ kind: 'literal', value: Number(lit.text) });
  }
  if (ts.isBigIntLiteral(lit)) {
    return createAnnotated({ kind: 'literal', value: BigInt(lit.text.replace(/n$/, '')) });
  }
  if (ts.isPrefixUnaryExpression(lit)) {
    const sign = lit.operator === ts.SyntaxKind.MinusToken ? -1 : 1;
    if (ts.isNumericLiteral(lit.operand)) {
      return createAnnotated({ kind: 'literal', value: sign * Number(lit.operand.text) });
    }
    if (ts.isBigIntLiteral(lit.operand)) {
      const val = BigInt(lit.operand.text.replace(/n$/, ''));
      return createAnnotated({ kind: 'literal', value: sign < 0 ? -val : val });
    }
  }
  return createAnnotated({ kind: 'primitive', type: 'unknown' });
}

function parseTupleTypeNode(node: ts.TupleTypeNode, ctx: ParseContext): AnnotatedSchemaNode {
  const fixedItems: AnnotatedSchemaNode[] = [];
  const optionalItems: AnnotatedSchemaNode[] = [];
  let restItem: AnnotatedSchemaNode | undefined;

  for (const elem of node.elements) {
    if (ts.isNamedTupleMember(elem)) {
      if (elem.dotDotDotToken) {
        const inner = parseTypeNode(elem.type, ctx);
        restItem = unwrapArrayItem(inner);
      } else if (elem.questionToken) {
        optionalItems.push(parseTypeNode(elem.type, ctx));
      } else {
        fixedItems.push(parseTypeNode(elem.type, ctx));
      }
    } else if (ts.isOptionalTypeNode(elem)) {
      optionalItems.push(parseTypeNode(elem.type, ctx));
    } else if (ts.isRestTypeNode(elem)) {
      const inner = parseTypeNode(elem.type, ctx);
      restItem = unwrapArrayItem(inner);
    } else {
      fixedItems.push(parseTypeNode(elem, ctx));
    }
  }

  if (optionalItems.length > 0) {
    ctx.currentHasOptionalTuple = true;
  }

  return createAnnotated({
    kind: 'tuple',
    items: [
      ...fixedItems,
      ...optionalItems.map((opt) =>
        createAnnotated({ kind: 'wrapper', wrapper: 'optional', inner: opt }),
      ),
    ],
    ...(restItem ? { rest: restItem } : {}),
  });
}

function unwrapArrayItem(node: AnnotatedSchemaNode): AnnotatedSchemaNode {
  if (node.node.kind === 'array') {
    return node.node.item;
  }
  return node;
}

function cloneAnnotated(a: AnnotatedSchemaNode): AnnotatedSchemaNode {
  return {
    node: a.node,
    actions: [...a.actions],
    ...(a.metadata ? { metadata: a.metadata } : {}),
    ...(a.comment ? { comment: a.comment } : {}),
    ...(a.objectModeOverride ? { objectModeOverride: a.objectModeOverride } : {}),
    ...(a.hasDefault ? { hasDefault: true, defaultValue: a.defaultValue } : {}),
  };
}

export function parseObjectMembers(
  members: ts.NodeArray<ts.TypeElement>,
  ctx: ParseContext,
  objectMode: ObjectMode,
  extendsRefs?: string[],
): AnnotatedSchemaNode {
  const entries: ObjectPropertyNode[] = [];
  let restNode: AnnotatedSchemaNode | undefined;

  for (const member of members) {
    if (ts.isPropertySignature(member)) {
      const propName = getPropertyName(member.name);
      if (!propName) continue;

      const isOptional = Boolean(member.questionToken);
      const isReadonly = Boolean(
        member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword),
      );
      const jsdoc = parseJSDoc(member, ctx.sourceFile);
      const baseSchema = member.type
        ? parseTypeNode(member.type, ctx)
        : createAnnotated({ kind: 'primitive', type: 'any' });

      // Apply property JSDoc actions, metadata, object override
      const mergedActions: PipeActionNode[] = [...baseSchema.actions, ...jsdoc.actions];
      const schema: AnnotatedSchemaNode = {
        ...baseSchema,
        actions: mergedActions,
        ...(jsdoc.metadata ? { metadata: { ...baseSchema.metadata, ...jsdoc.metadata } } : {}),
        ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
        ...(jsdoc.objectModeOverride ? { objectModeOverride: jsdoc.objectModeOverride } : {}),
        ...(jsdoc.hasDefault ? { hasDefault: true, defaultValue: jsdoc.defaultValue } : {}),
      };

      // Apply objectModeOverride from property JSDoc to inline object
      if (schema.objectModeOverride && schema.node.kind === 'object') {
        schema.node.mode = schema.objectModeOverride;
      }

      // Wrap optionality & nullability cleanly
      const wrapped = wrapPropertyOptionality(schema, isOptional, ctx.exactOptionalPropertyTypes);

      if (jsdoc.hasDefault) {
        ctx.currentHasDefault = true;
      }
      if (isReadonly) {
        wrapped.actions.push({ kind: 'readonly' });
        ctx.currentHasReadonly = true;
      }

      entries.push({
        name: propName,
        optional: isOptional,
        readonly: isReadonly,
        schema: wrapped,
        ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
      });
    } else if (ts.isIndexSignatureDeclaration(member)) {
      restNode = parseTypeNode(member.type, ctx);
    } else if (ts.isMethodSignature(member)) {
      const propName = getPropertyName(member.name);
      if (!propName) continue;
      const isOptional = Boolean(member.questionToken);
      ctx.currentHasUnverifiableType = true;
      ctx.warnings.push(
        createDiagnostic(
          'warning',
          'FUNCTION_TYPE_APPROX',
          `Method "${propName}" parameters and return type are not runtime-checked; emitted v.function().`,
          getNodeLocation(member, ctx.sourceFile),
          propName,
        ),
      );
      const fnNode = createAnnotated({ kind: 'primitive', type: 'function' });
      entries.push({
        name: propName,
        optional: isOptional,
        readonly: false,
        schema: wrapPropertyOptionality(fnNode, isOptional, ctx.exactOptionalPropertyTypes),
      });
    }
  }

  // Pure index signature -> `v.record(v.string(), rest)`
  if (entries.length === 0 && restNode && (!extendsRefs || extendsRefs.length === 0)) {
    return createAnnotated({
      kind: 'record',
      key: createAnnotated({ kind: 'primitive', type: 'string' }),
      value: restNode,
    });
  }

  return createAnnotated({
    kind: 'object',
    mode: objectMode,
    entries,
    ...(restNode ? { rest: restNode } : {}),
    ...(extendsRefs && extendsRefs.length > 0 ? { extendsRefs } : {}),
  });
}

function wrapPropertyOptionality(
  schema: AnnotatedSchemaNode,
  isOptional: boolean,
  exactOptionalPropertyTypes: boolean,
): AnnotatedSchemaNode {
  const hasDefault = schema.hasDefault;
  const defaultValue = schema.defaultValue;

  // Inspect union/wrapper flags on top-level schema
  const { inner, hasNull, hasUndefined } = peelNullUndefined(schema);

  if (isOptional) {
    if (hasNull && hasUndefined) {
      return makeWrapper(
        'nullish',
        inner,
        schema.comment,
        hasDefault,
        defaultValue,
        schema.metadata,
      );
    }
    if (hasNull) {
      if (exactOptionalPropertyTypes) {
        const nullableInner = createAnnotated({
          kind: 'wrapper',
          wrapper: 'nullable',
          inner,
        });
        return makeWrapper(
          'exactOptional',
          nullableInner,
          schema.comment,
          hasDefault,
          defaultValue,
          schema.metadata,
        );
      }
      return makeWrapper(
        'nullish',
        inner,
        schema.comment,
        hasDefault,
        defaultValue,
        schema.metadata,
      );
    }
    if (hasUndefined) {
      return makeWrapper(
        'optional',
        inner,
        schema.comment,
        hasDefault,
        defaultValue,
        schema.metadata,
      );
    }
    // Plain `x?: T`
    const wrapper = exactOptionalPropertyTypes ? 'exactOptional' : 'optional';
    return makeWrapper(wrapper, inner, schema.comment, hasDefault, defaultValue, schema.metadata);
  }

  // Required property
  if (hasNull && hasUndefined) {
    const nullableInner = createAnnotated({ kind: 'wrapper', wrapper: 'nullable', inner });
    return makeWrapper(
      'undefinedable',
      nullableInner,
      schema.comment,
      hasDefault,
      defaultValue,
      schema.metadata,
    );
  }
  if (hasUndefined) {
    return makeWrapper(
      'undefinedable',
      inner,
      schema.comment,
      hasDefault,
      defaultValue,
      schema.metadata,
    );
  }
  if (hasNull) {
    return makeWrapper(
      'nullable',
      inner,
      schema.comment,
      hasDefault,
      defaultValue,
      schema.metadata,
    );
  }

  // Required property with `@default`: wrap in `optional(schema, default)` so missing input uses default
  if (hasDefault) {
    return makeWrapper(
      'optional',
      stripDefaultAndMeta(schema),
      schema.comment,
      true,
      defaultValue,
      schema.metadata,
    );
  }

  return schema;
}

function peelNullUndefined(schema: AnnotatedSchemaNode): {
  inner: AnnotatedSchemaNode;
  hasNull: boolean;
  hasUndefined: boolean;
} {
  if (schema.node.kind === 'union') {
    let hasNull = false;
    let hasUndefined = false;
    const rest: AnnotatedSchemaNode[] = [];
    for (const opt of schema.node.options) {
      if (opt.node.kind === 'primitive' && opt.node.type === 'null') {
        hasNull = true;
      } else if (opt.node.kind === 'primitive' && opt.node.type === 'undefined') {
        hasUndefined = true;
      } else {
        rest.push(opt);
      }
    }
    if ((hasNull || hasUndefined) && rest.length > 0) {
      const baseInner: AnnotatedSchemaNode =
        rest.length === 1
          ? {
              ...rest[0]!,
              actions: [...rest[0]!.actions, ...schema.actions],
              ...(schema.metadata
                ? { metadata: { ...rest[0]!.metadata, ...schema.metadata } }
                : {}),
            }
          : createAnnotated(
              { kind: 'union', options: rest },
              { actions: schema.actions, metadata: schema.metadata },
            );
      return { inner: baseInner, hasNull, hasUndefined };
    }
  }
  if (schema.node.kind === 'wrapper') {
    if (schema.node.wrapper === 'nullable') {
      return { inner: schema.node.inner, hasNull: true, hasUndefined: false };
    }
    if (schema.node.wrapper === 'undefinedable') {
      if (
        schema.node.inner.node.kind === 'wrapper' &&
        schema.node.inner.node.wrapper === 'nullable'
      ) {
        return { inner: schema.node.inner.node.inner, hasNull: true, hasUndefined: true };
      }
      return { inner: schema.node.inner, hasNull: false, hasUndefined: true };
    }
    if (schema.node.wrapper === 'nullish') {
      return { inner: schema.node.inner, hasNull: true, hasUndefined: true };
    }
  }
  return { inner: stripDefaultAndMeta(schema), hasNull: false, hasUndefined: false };
}

function stripDefaultAndMeta(schema: AnnotatedSchemaNode): AnnotatedSchemaNode {
  return {
    node: schema.node,
    actions: schema.actions,
    ...(schema.objectModeOverride ? { objectModeOverride: schema.objectModeOverride } : {}),
  };
}

function makeWrapper(
  wrapper: 'optional' | 'exactOptional' | 'nullable' | 'nullish' | 'undefinedable',
  inner: AnnotatedSchemaNode,
  comment?: string,
  hasDefault?: boolean,
  defaultValue?: unknown,
  metadata?: AnnotatedSchemaNode['metadata'],
): AnnotatedSchemaNode {
  const wrapperNode: SchemaNode = {
    kind: 'wrapper',
    wrapper,
    inner,
    ...(hasDefault ? { hasDefault: true, defaultValue } : {}),
  };
  return createAnnotated(wrapperNode, {
    ...(comment ? { comment } : {}),
    ...(metadata ? { metadata } : {}),
    ...(hasDefault ? { hasDefault: true, defaultValue } : {}),
  });
}

function parseUnionTypeNode(typeNode: ts.UnionTypeNode, ctx: ParseContext): AnnotatedSchemaNode {
  const options = typeNode.types.map((t) => parseTypeNode(t, ctx));
  // Deduplicate exact primitive null/undefined duplicates
  return createAnnotated({ kind: 'union', options });
}

function parseTypeReferenceNode(
  typeNode: ts.TypeReferenceNode,
  ctx: ParseContext,
): AnnotatedSchemaNode {
  // Handle qualified enum member reference like `Role.Admin`
  if (ts.isQualifiedName(typeNode.typeName)) {
    const leftName = ts.isIdentifier(typeNode.typeName.left)
      ? typeNode.typeName.left.text
      : typeNode.typeName.left.getText(ctx.sourceFile);
    const memberName = typeNode.typeName.right.text;
    const localDecl = ctx.localDeclarations.get(leftName);
    if (localDecl?.kind === 'constEnum') {
      const val = ctx.enumValues.get(leftName)?.get(memberName);
      if (val !== undefined) {
        return createAnnotated({ kind: 'literal', value: val });
      }
    }
    if (localDecl?.kind === 'enum') {
      ctx.currentDependencies.add(leftName);
      const val = ctx.enumValues.get(leftName)?.get(memberName) ?? memberName;
      return createAnnotated({
        kind: 'literal',
        value: val,
        enumRef: { enumName: leftName, memberName },
      });
    }
    // Fallback via TypeChecker
    const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
    return convertTsTypeToSchema(tsType, ctx, typeNode);
  }

  const name = typeNode.typeName.text;
  const typeArgs = typeNode.typeArguments ?? [];

  // Built-in JS types
  if (name === 'Date' && typeArgs.length === 0) {
    return createAnnotated({ kind: 'primitive', type: 'date' });
  }
  if ((name === 'Array' || name === 'ReadonlyArray') && typeArgs.length === 1) {
    const arr = createAnnotated({ kind: 'array', item: parseTypeNode(typeArgs[0]!, ctx) });
    if (name === 'ReadonlyArray') {
      arr.actions.push({ kind: 'readonly' });
      ctx.currentHasReadonly = true;
    }
    return arr;
  }
  if (name === 'Set' && typeArgs.length === 1) {
    return createAnnotated({ kind: 'set', value: parseTypeNode(typeArgs[0]!, ctx) });
  }
  if (name === 'Map' && typeArgs.length === 2) {
    return createAnnotated({
      kind: 'map',
      key: parseTypeNode(typeArgs[0]!, ctx),
      value: parseTypeNode(typeArgs[1]!, ctx),
    });
  }
  if (name === 'Promise' && typeArgs.length >= 1) {
    ctx.currentHasUnverifiableType = true;
    ctx.warnings.push(
      createDiagnostic(
        'warning',
        'PROMISE_TYPE_APPROX',
        'Promise<T> inner type is not synchronously runtime-checked; emitted v.promise().',
        getNodeLocation(typeNode, ctx.sourceFile),
      ),
    );
    return createAnnotated({ kind: 'primitive', type: 'promise' });
  }

  // Utility types
  if (name === 'Partial' && typeArgs.length === 1) {
    return createAnnotated({
      kind: 'utility',
      op: 'partial',
      target: parseTypeNode(typeArgs[0]!, ctx),
    });
  }
  if (name === 'Required' && typeArgs.length === 1) {
    return createAnnotated({
      kind: 'utility',
      op: 'required',
      target: parseTypeNode(typeArgs[0]!, ctx),
    });
  }
  if (name === 'Readonly' && typeArgs.length === 1) {
    const inner = parseTypeNode(typeArgs[0]!, ctx);
    inner.actions.push({ kind: 'readonly' });
    ctx.currentHasReadonly = true;
    return inner;
  }
  if ((name === 'Pick' || name === 'Omit') && typeArgs.length === 2) {
    const keys = extractLiteralStringKeys(typeArgs[1]!, ctx);
    if (keys) {
      return createAnnotated({
        kind: 'utility',
        op: name === 'Pick' ? 'pick' : 'omit',
        target: parseTypeNode(typeArgs[0]!, ctx),
        keys,
      });
    }
    const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
    return convertTsTypeToSchema(tsType, ctx, typeNode);
  }
  if (name === 'Record' && typeArgs.length === 2) {
    const keyKeys = extractLiteralStringKeys(typeArgs[0]!, ctx);
    const valNode = parseTypeNode(typeArgs[1]!, ctx);
    // Finite literal-union `Record<'a' | 'b', T>` -> `v.object({ a: T, b: T })`
    // because Valibot's `v.record(v.picklist(...), T)` infers Partial<Record<...>>.
    if (keyKeys && keyKeys.length > 0) {
      return createAnnotated({
        kind: 'object',
        mode: ctx.objectMode,
        entries: keyKeys.map((k) => ({
          name: k,
          optional: false,
          readonly: false,
          schema: cloneAnnotated(valNode),
        })),
      });
    }
    const keyNode = parseTypeNode(typeArgs[0]!, ctx);
    return createAnnotated({ kind: 'record', key: keyNode, value: valNode });
  }
  if (name === 'NonNullable' && typeArgs.length === 1) {
    const inner = parseTypeNode(typeArgs[0]!, ctx);
    if (inner.node.kind === 'union') {
      const filtered = inner.node.options.filter(
        (o) =>
          !(o.node.kind === 'primitive' && (o.node.type === 'null' || o.node.type === 'undefined')),
      );
      if (filtered.length === 1) return filtered[0]!;
      if (filtered.length > 1) return createAnnotated({ kind: 'union', options: filtered });
    }
    return createAnnotated({ kind: 'wrapper', wrapper: 'nonNullish', inner });
  }
  if (
    (name === 'Extract' ||
      name === 'Exclude' ||
      name === 'ReturnType' ||
      name === 'Parameters' ||
      name === 'Awaited') &&
    typeArgs.length >= 1
  ) {
    const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
    return convertTsTypeToSchema(tsType, ctx, typeNode);
  }

  // Concrete instantiated generic local alias (e.g. Paginated<User>)
  if (typeArgs.length > 0) {
    const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
    return convertTsTypeToSchema(tsType, ctx, typeNode);
  }

  // Local declaration reference
  if (ctx.localDeclarations.has(name)) {
    ctx.currentDependencies.add(name);
    return createAnnotated({ kind: 'ref', targetName: name });
  }

  // External imported type/enum reference
  const ext = ctx.externalImports.get(name);
  if (ext) {
    if (ext.resolvedSchemaModule) {
      return createAnnotated({
        kind: 'ref',
        targetName: ext.importedName,
        externalModule: ext.resolvedSchemaModule,
        isEnumValue: ext.isEnum,
      });
    }
    // No mapped schema module — try TypeChecker expansion for imported types
    const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
    if (tsType) {
      return convertTsTypeToSchema(tsType, ctx, typeNode);
    }
  }

  // Fallback for unknown references (e.g. ambient global types)
  const tsType = ctx.checker.getTypeFromTypeNode(typeNode);
  if (tsType && !(tsType.flags & ts.TypeFlags.Any)) {
    return convertTsTypeToSchema(tsType, ctx, typeNode);
  }

  return handleUnsupported(
    typeNode,
    ctx,
    'UNRESOLVED_TYPE_REF',
    `Could not resolve type reference "${name}".`,
    name,
  );
}

function extractLiteralStringKeys(node: ts.TypeNode, ctx: ParseContext): string[] | undefined {
  if (ts.isParenthesizedTypeNode(node)) {
    return extractLiteralStringKeys(node.type, ctx);
  }
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    return [node.literal.text];
  }
  if (ts.isUnionTypeNode(node)) {
    const keys: string[] = [];
    for (const part of node.types) {
      const sub = extractLiteralStringKeys(part, ctx);
      if (!sub) return undefined;
      keys.push(...sub);
    }
    return keys;
  }
  // Check local type alias / enum via TypeChecker
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const tsType = ctx.checker.getTypeFromTypeNode(node);
    if (tsType.isStringLiteral()) {
      return [tsType.value];
    }
    if (tsType.isUnion()) {
      const keys: string[] = [];
      for (const part of tsType.types) {
        if (part.isStringLiteral()) {
          keys.push(part.value);
        } else {
          return undefined;
        }
      }
      return keys;
    }
  }
  return undefined;
}

function getPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

export function handleUnsupported(
  node: ts.Node,
  ctx: ParseContext,
  code: string,
  message: string,
  symbol?: string,
): AnnotatedSchemaNode {
  const loc = getNodeLocation(node, ctx.sourceFile);
  if (ctx.unsupportedFallback === 'error') {
    ctx.errors.push(createDiagnostic('error', code, message, loc, symbol));
    return createAnnotated({ kind: 'primitive', type: 'unknown' });
  }
  ctx.warnings.push(createDiagnostic('warning', code, message, loc, symbol));
  return createAnnotated({
    kind: 'primitive',
    type: ctx.unsupportedFallback === 'any' ? 'any' : 'unknown',
  });
}
