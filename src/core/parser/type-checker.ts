import ts from 'typescript';
import { createDiagnostic, getNodeLocation } from '../diagnostics';
import { type AnnotatedSchemaNode, type ObjectPropertyNode, createAnnotated } from '../ir';
import type { ParseContext } from './parse-type';

/**
 * Fallback converter from resolved `ts.Type` (from `ts.TypeChecker`) to IR.
 * Used for `Extract`, `Exclude`, `ReturnType`, `Parameters`, `Awaited`,
 * concrete instantiated generics, `keyof`, and indexed access types.
 */
export function convertTsTypeToSchema(
  type: ts.Type,
  ctx: ParseContext,
  originNode?: ts.Node,
  visited = new Set<ts.Type>(),
): AnnotatedSchemaNode {
  const flags = type.flags;

  if (flags & ts.TypeFlags.Never) return createAnnotated({ kind: 'primitive', type: 'never' });
  if (flags & ts.TypeFlags.Any) return createAnnotated({ kind: 'primitive', type: 'any' });
  if (flags & ts.TypeFlags.Unknown) return createAnnotated({ kind: 'primitive', type: 'unknown' });
  if (flags & ts.TypeFlags.Void) return createAnnotated({ kind: 'primitive', type: 'void' });
  if (flags & ts.TypeFlags.Undefined) {
    return createAnnotated({ kind: 'primitive', type: 'undefined' });
  }
  if (flags & ts.TypeFlags.Null) return createAnnotated({ kind: 'primitive', type: 'null' });
  if (flags & ts.TypeFlags.String) return createAnnotated({ kind: 'primitive', type: 'string' });
  if (flags & ts.TypeFlags.Number) return createAnnotated({ kind: 'primitive', type: 'number' });
  if (flags & ts.TypeFlags.BigInt) return createAnnotated({ kind: 'primitive', type: 'bigint' });
  if (flags & ts.TypeFlags.ESSymbol || flags & ts.TypeFlags.UniqueESSymbol) {
    return createAnnotated({ kind: 'primitive', type: 'symbol' });
  }
  if (flags & ts.TypeFlags.BooleanLiteral) {
    const val = (type as { intrinsicName?: string }).intrinsicName === 'true';
    return createAnnotated({ kind: 'literal', value: val });
  }
  if (flags & ts.TypeFlags.Boolean) return createAnnotated({ kind: 'primitive', type: 'boolean' });
  if (type.isStringLiteral()) {
    return createAnnotated({ kind: 'literal', value: type.value });
  }
  if (type.isNumberLiteral()) {
    return createAnnotated({ kind: 'literal', value: type.value });
  }
  if (flags & ts.TypeFlags.BigIntLiteral) {
    const pseudo = (type as ts.BigIntLiteralType).value;
    const str = `${pseudo.negative ? '-' : ''}${pseudo.base10Value}`;
    return createAnnotated({ kind: 'literal', value: BigInt(str) });
  }

  // Cycle protection
  if (visited.has(type)) {
    const symName = type.aliasSymbol?.getName() ?? type.getSymbol()?.getName();
    if (symName && ctx.localDeclarations.has(symName)) {
      ctx.currentDependencies.add(symName);
      return createAnnotated({ kind: 'ref', targetName: symName });
    }
    return createAnnotated({ kind: 'primitive', type: 'unknown' });
  }
  visited.add(type);

  try {
    // Union
    if (type.isUnion()) {
      // Collapse true | false back into boolean
      const hasTrue = type.types.some(
        (t) =>
          t.flags & ts.TypeFlags.BooleanLiteral &&
          (t as { intrinsicName?: string }).intrinsicName === 'true',
      );
      const hasFalse = type.types.some(
        (t) =>
          t.flags & ts.TypeFlags.BooleanLiteral &&
          (t as { intrinsicName?: string }).intrinsicName === 'false',
      );
      const options: AnnotatedSchemaNode[] = [];
      let boolAdded = false;
      for (const part of type.types) {
        if (hasTrue && hasFalse && part.flags & ts.TypeFlags.BooleanLiteral) {
          if (!boolAdded) {
            options.push(createAnnotated({ kind: 'primitive', type: 'boolean' }));
            boolAdded = true;
          }
          continue;
        }
        options.push(convertTsTypeToSchema(part, ctx, originNode, new Set(visited)));
      }
      if (options.length === 1) return options[0]!;
      return createAnnotated({ kind: 'union', options });
    }

    // Intersection
    if (type.isIntersection()) {
      const options = type.types.map((part) =>
        convertTsTypeToSchema(part, ctx, originNode, new Set(visited)),
      );
      return createAnnotated({ kind: 'intersection', options });
    }

    // Call signatures (function types)
    if (type.getCallSignatures().length > 0 && type.getProperties().length === 0) {
      ctx.currentHasUnverifiableType = true;
      ctx.warnings.push(
        createDiagnostic(
          'warning',
          'FUNCTION_TYPE_APPROX',
          'Function type parameters and return type are not runtime-checked; emitted v.function().',
          getNodeLocation(originNode, ctx.sourceFile),
        ),
      );
      return createAnnotated({ kind: 'primitive', type: 'function' });
    }

    // Built-in object types
    const symName = type.getSymbol()?.getName();
    if (symName === 'Date') {
      return createAnnotated({ kind: 'primitive', type: 'date' });
    }
    if (symName === 'Promise') {
      ctx.currentHasUnverifiableType = true;
      return createAnnotated({ kind: 'primitive', type: 'promise' });
    }

    // Tuple
    if (ctx.checker.isTupleType(type)) {
      const typeRef = type as ts.TupleTypeReference;
      const args = ctx.checker.getTypeArguments(typeRef);
      const items = args.map((arg) =>
        convertTsTypeToSchema(arg, ctx, originNode, new Set(visited)),
      );
      const tupleNode = createAnnotated({ kind: 'tuple', items });
      if (typeRef.target.readonly) {
        tupleNode.actions.push({ kind: 'readonly' });
        ctx.currentHasReadonly = true;
      }
      return tupleNode;
    }

    // Array / ReadonlyArray
    if (ctx.checker.isArrayType(type)) {
      const typeArgs = ctx.checker.getTypeArguments(type as ts.TypeReference);
      const itemType = typeArgs[0] ?? ctx.checker.getAnyType();
      const arr = createAnnotated({
        kind: 'array',
        item: convertTsTypeToSchema(itemType, ctx, originNode, new Set(visited)),
      });
      if (symName === 'ReadonlyArray') {
        arr.actions.push({ kind: 'readonly' });
        ctx.currentHasReadonly = true;
      }
      return arr;
    }

    if (symName === 'Set') {
      const typeArgs = ctx.checker.getTypeArguments(type as ts.TypeReference);
      const elemType = typeArgs[0] ?? ctx.checker.getAnyType();
      return createAnnotated({
        kind: 'set',
        value: convertTsTypeToSchema(elemType, ctx, originNode, new Set(visited)),
      });
    }

    if (symName === 'Map') {
      const typeArgs = ctx.checker.getTypeArguments(type as ts.TypeReference);
      const keyType = typeArgs[0] ?? ctx.checker.getAnyType();
      const valType = typeArgs[1] ?? ctx.checker.getAnyType();
      return createAnnotated({
        kind: 'map',
        key: convertTsTypeToSchema(keyType, ctx, originNode, new Set(visited)),
        value: convertTsTypeToSchema(valType, ctx, originNode, new Set(visited)),
      });
    }

    // Object type
    if (flags & ts.TypeFlags.Object) {
      const props = type.getProperties();
      const stringIndex = ctx.checker.getIndexTypeOfType(type, ts.IndexKind.String);
      const entries: ObjectPropertyNode[] = [];

      for (const prop of props) {
        const propName = prop.getName();
        const isOptional = Boolean(prop.flags & ts.SymbolFlags.Optional);
        const decl = prop.valueDeclaration ?? prop.declarations?.[0];
        const isReadonly = decl
          ? Boolean(
              ts.canHaveModifiers(decl) &&
                ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword),
            )
          : false;

        const propType = decl
          ? ctx.checker.getTypeOfSymbolAtLocation(prop, decl)
          : ctx.checker.getTypeOfSymbol(prop);

        // If this property refers to a known local declaration without generics, keep it as a ref
        const aliasName = propType.aliasSymbol?.getName() ?? propType.getSymbol()?.getName();
        let propSchema: AnnotatedSchemaNode;
        if (
          aliasName &&
          ctx.localDeclarations.has(aliasName) &&
          !propType.aliasTypeArguments?.length &&
          !(propType.flags & ts.TypeFlags.Union)
        ) {
          ctx.currentDependencies.add(aliasName);
          propSchema = createAnnotated({ kind: 'ref', targetName: aliasName });
        } else {
          propSchema = convertTsTypeToSchema(propType, ctx, decl ?? originNode, new Set(visited));
        }

        if (isOptional) {
          // Strip duplicate undefined from TS optional property union
          if (propSchema.node.kind === 'union') {
            const nonUndef = propSchema.node.options.filter(
              (o) => !(o.node.kind === 'primitive' && o.node.type === 'undefined'),
            );
            const hasNull = nonUndef.some(
              (o) => o.node.kind === 'primitive' && o.node.type === 'null',
            );
            const core = nonUndef.filter(
              (o) => !(o.node.kind === 'primitive' && o.node.type === 'null'),
            );
            if (hasNull && core.length > 0) {
              const inner =
                core.length === 1 ? core[0]! : createAnnotated({ kind: 'union', options: core });
              propSchema = createAnnotated({
                kind: 'wrapper',
                wrapper: ctx.exactOptionalPropertyTypes ? 'exactOptional' : 'nullish',
                inner: ctx.exactOptionalPropertyTypes
                  ? createAnnotated({ kind: 'wrapper', wrapper: 'nullable', inner })
                  : inner,
              });
            } else {
              const inner =
                nonUndef.length === 1
                  ? nonUndef[0]!
                  : createAnnotated({ kind: 'union', options: nonUndef });
              propSchema = createAnnotated({
                kind: 'wrapper',
                wrapper: ctx.exactOptionalPropertyTypes ? 'exactOptional' : 'optional',
                inner,
              });
            }
          } else {
            propSchema = createAnnotated({
              kind: 'wrapper',
              wrapper: ctx.exactOptionalPropertyTypes ? 'exactOptional' : 'optional',
              inner: propSchema,
            });
          }
        }

        if (isReadonly) {
          propSchema.actions.push({ kind: 'readonly' });
          ctx.currentHasReadonly = true;
        }

        entries.push({
          name: propName,
          optional: isOptional,
          readonly: isReadonly,
          schema: propSchema,
        });
      }

      const rest = stringIndex
        ? convertTsTypeToSchema(stringIndex, ctx, originNode, new Set(visited))
        : undefined;

      if (entries.length === 0 && rest) {
        return createAnnotated({
          kind: 'record',
          key: createAnnotated({ kind: 'primitive', type: 'string' }),
          value: rest,
        });
      }

      return createAnnotated({
        kind: 'object',
        mode: ctx.objectMode,
        entries,
        ...(rest ? { rest } : {}),
      });
    }

    return createAnnotated({
      kind: 'primitive',
      type: ctx.unsupportedFallback === 'any' ? 'any' : 'unknown',
    });
  } finally {
    visited.delete(type);
  }
}
