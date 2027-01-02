import ts from 'typescript';
import type { ParseContext } from './context';
import { createTemplateLiteralRegex } from './template-literal';

interface FitOptions {
  /** Whether a property that is missing from an object gets a default of its own */
  hasDefault: (property: ts.Symbol) => boolean;
}

/** Check whether a JavaScript literal from a JSDoc tag can be assigned to a type. */
export function fitsType(
  value: unknown,
  type: ts.Type,
  ctx: ParseContext,
  options: FitOptions,
): boolean {
  const { flags } = type;
  const fits = (part: unknown, partType: ts.Type) => fitsType(part, partType, ctx, options);

  if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  if (type.isUnion()) return type.types.some((part) => fits(value, part));
  if (type.isIntersection()) {
    // The brand of `string & { __brand: 'Id' }` only exists at compile time
    const primitives = type.types.filter((part) => !(part.flags & ts.TypeFlags.Object));
    if (primitives.length > 0) return primitives.every((part) => fits(value, part));
    return !isContradiction(type, type.types) && fitsObject(value, type, ctx, options);
  }

  if (value === undefined) return Boolean(flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
  if (value === null) return Boolean(flags & ts.TypeFlags.Null);
  if (typeof value === 'string') {
    if (flags & ts.TypeFlags.String) return true;
    if (flags & ts.TypeFlags.TemplateLiteral) {
      return createTemplateLiteralRegex(type as ts.TemplateLiteralType)?.test(value) ?? false;
    }
    return type.isStringLiteral() && type.value === value;
  }
  if (typeof value === 'number') {
    return Boolean(flags & ts.TypeFlags.Number) || (type.isNumberLiteral() && type.value === value);
  }
  if (typeof value === 'bigint') {
    return Boolean(flags & ts.TypeFlags.BigInt) || getBigIntValue(type) === value;
  }
  if (typeof value === 'boolean') {
    if (flags & ts.TypeFlags.Boolean) return true;
    return (
      Boolean(flags & ts.TypeFlags.BooleanLiteral) &&
      ctx.checker.typeToString(type) === String(value)
    );
  }

  if (!Array.isArray(value)) return fitsObject(value, type, ctx, options);
  if (ctx.checker.isTupleType(type)) {
    return fitsTuple(value, type as ts.TupleTypeReference, ctx, fits);
  }
  if (!ctx.checker.isArrayType(type)) return false;
  const [item] = ctx.checker.getTypeArguments(type as ts.TypeReference);
  return value.every((element) => fits(element, item!));
}

/** TypeScript reduces objects with conflicting literals to `never`, which has no properties. */
export function isContradiction(type: ts.Type, parts: readonly ts.Type[]): boolean {
  const hasProperties = (part: ts.Type) => part.getProperties().length > 0;
  return !hasProperties(type) && parts.some(hasProperties);
}

/** Return the value of a bigint literal type. */
export function getBigIntValue(type: ts.Type): bigint | undefined {
  if (!(type.flags & ts.TypeFlags.BigIntLiteral)) return undefined;
  const { negative, base10Value } = (type as ts.BigIntLiteralType).value;
  return BigInt(`${negative ? '-' : ''}${base10Value}`);
}

function fitsTuple(
  value: unknown[],
  type: ts.TupleTypeReference,
  ctx: ParseContext,
  fits: (value: unknown, type: ts.Type) => boolean,
): boolean {
  const { elementFlags } = type.target;
  const elements = ctx.checker.getTypeArguments(type);
  const restIndex = elementFlags.findIndex((flag) => flag & ts.ElementFlags.Variable);
  // A rest element in the middle would need matching from both ends
  if (restIndex !== -1 && restIndex < elements.length - 1) return false;
  if (restIndex === -1 && value.length > elements.length) return false;

  // Valibot types optional elements as `T | undefined` at a fixed position, so none can be left out
  const isComplete = elementFlags.every(
    (flag, index) => index < value.length || flag & ts.ElementFlags.Variable,
  );
  return (
    isComplete && value.every((item, index) => fits(item, elements[index] ?? elements.at(-1)!))
  );
}

function fitsObject(
  value: unknown,
  type: ts.Type,
  ctx: ParseContext,
  options: FitOptions,
): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (type.flags & ts.TypeFlags.NonPrimitive) return true;
  if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return false;
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) return false;
  if (ctx.checker.isArrayType(type) || ctx.checker.isTupleType(type)) return false;

  // Instances such as `URL` or `Map` can't be written as a literal
  const symbol = type.getSymbol();
  const isGlobal = symbol?.declarations?.some((d) => ctx.isGlobalTypesFile(d.getSourceFile()));
  if (isGlobal && symbol!.flags & ts.SymbolFlags.Value) return false;

  const entries = new Map(Object.entries(value));
  for (const property of type.getProperties()) {
    const name = property.getName();
    if (!entries.has(name)) {
      if (property.flags & ts.SymbolFlags.Optional) continue;
      if (options.hasDefault(property)) continue;
      return false;
    }
    const propertyType = ctx.checker.getTypeOfSymbol(property);
    if (!fitsType(entries.get(name), propertyType, ctx, options)) return false;
    entries.delete(name);
  }

  const index = ctx.checker.getIndexTypeOfType(type, ts.IndexKind.String);
  return [...entries.values()].every(
    (entry) => index !== undefined && fitsType(entry, index, ctx, options),
  );
}
