import ts from 'typescript';
import type {
  AnnotatedSchemaNode,
  DefaultValue,
  EnumRefInfo,
  PipeActionKind,
  PipeActionNode,
} from '../ir';
import { type ParseContext, warn } from './context';
import { type ParsedJSDoc, parseIsoDate, parseLiteralValue, stripQuotes } from './parse-jsdoc';

type ValueCategory =
  'string' | 'number' | 'bigint' | 'boolean' | 'date' | 'array' | 'collection' | 'any' | 'other';

const COLLECTIONS = new Set(['Set', 'ReadonlySet', 'Map', 'ReadonlyMap']);

const TAG_NAMES: Partial<Record<PipeActionKind, string>> = {
  minValue: '@minimum',
  maxValue: '@maximum',
  gtValue: '@exclusiveMinimum',
  ltValue: '@exclusiveMaximum',
  multipleOf: '@multipleOf',
  integer: '@integer',
  minLength: '@minLength / @minItems',
  maxLength: '@maxLength / @maxItems',
  regex: '@pattern',
  uniqueItems: '@uniqueItems',
};

function getSupportedCategories(kind: PipeActionKind): ValueCategory[] {
  switch (kind) {
    case 'minValue':
    case 'maxValue':
    case 'gtValue':
    case 'ltValue':
      return ['number', 'bigint', 'date'];
    case 'multipleOf':
      return ['number', 'bigint'];
    case 'integer':
      return ['number'];
    case 'minLength':
    case 'maxLength':
      return ['string', 'array', 'collection'];
    case 'uniqueItems':
      return ['array'];
    default:
      return ['string'];
  }
}

/** Apply validation tags and metadata, skipping tags that don't fit the TypeScript type. */
export function applyJSDoc(
  schema: AnnotatedSchemaNode,
  jsdoc: ParsedJSDoc,
  type: ts.Type,
  ctx: ParseContext,
  node: ts.Node,
): void {
  for (const problem of jsdoc.problems) warn(ctx, node, problem.code, problem.message);

  const category = categorize(type, ctx);
  for (const action of jsdoc.actions) {
    const converted = convertAction(action, category);
    if (converted) {
      schema.actions.push(converted);
    } else {
      const tag = TAG_NAMES[action.kind] ?? '@format';
      const typeName = ctx.checker.typeToString(type);
      warn(
        ctx,
        node,
        'INCOMPATIBLE_TAG',
        `${tag} does not apply to "${typeName}" and was ignored.`,
      );
    }
  }

  if (jsdoc.metadata) schema.metadata = { ...schema.metadata, ...jsdoc.metadata };
  if (jsdoc.objectModeOverride && schema.node.kind === 'object') {
    schema.node.mode = jsdoc.objectModeOverride;
  }
}

function convertAction(
  action: PipeActionNode,
  category: ValueCategory,
): PipeActionNode | undefined {
  if (!getSupportedCategories(action.kind).includes(category) && category !== 'any') {
    return undefined;
  }
  const value = action.args?.[0];
  if (value === undefined || value instanceof RegExp) return action;

  if (category === 'date') {
    const date = value instanceof Date ? value : new Date(value as number);
    return Number.isNaN(date.getTime()) ? undefined : { ...action, args: [date] };
  }
  if (typeof value !== 'number') return undefined;
  if (category === 'collection') {
    return { ...action, kind: action.kind === 'minLength' ? 'minSize' : 'maxSize' };
  }
  if (category === 'bigint') {
    return Number.isInteger(value) ? { ...action, args: [BigInt(value)] } : undefined;
  }
  return action;
}

/** Interpret the `@default` tag for the given type, or return undefined if it doesn't fit. */
export function resolveDefault(
  jsdoc: ParsedJSDoc,
  type: ts.Type,
  ctx: ParseContext,
  node: ts.Node,
): DefaultValue | undefined {
  if (jsdoc.defaultText === undefined) return undefined;
  const resolved = convertDefault(jsdoc.defaultText, type, ctx);
  if (!resolved) {
    const typeName = ctx.checker.typeToString(type);
    warn(
      ctx,
      node,
      'INVALID_DEFAULT',
      `@default ${jsdoc.defaultText} is not a valid "${typeName}" and was ignored.`,
    );
  }
  return resolved;
}

function convertDefault(text: string, type: ts.Type, ctx: ParseContext): DefaultValue | undefined {
  const parts = type.isUnion() ? type.types : [type];
  if (text === 'null' && parts.some((part) => part.flags & ts.TypeFlags.Null)) {
    return { value: null };
  }

  const enumRef = resolveEnumDefault(text, type, ctx);
  if (enumRef) return { enumRef };

  const value = parseLiteralValue(text);
  switch (categorize(type, ctx)) {
    case 'string': {
      const string = typeof value === 'string' ? value : stripQuotes(text);
      const literals = getLiteralValues(type);
      return !literals || literals.has(string) ? { value: string } : undefined;
    }
    case 'number': {
      const literals = getLiteralValues(type);
      return typeof value === 'number' && (!literals || literals.has(value))
        ? { value }
        : undefined;
    }
    case 'bigint':
      if (typeof value === 'bigint') return { value };
      return Number.isInteger(value) ? { value: BigInt(value as number) } : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? { value } : undefined;
    case 'date': {
      const date = parseIsoDate(stripQuotes(text));
      return date ? { value: date } : undefined;
    }
    case 'array':
      return Array.isArray(value) ? { value } : undefined;
    case 'collection':
      return undefined;
    case 'any':
      return { value };
    case 'other':
      // Mixed unions and objects: accept any real literal and let type verification judge it
      return value !== undefined && (typeof value !== 'string' || /^["']/.test(text))
        ? { value }
        : undefined;
  }
}

/** Match `Role.Admin` or a member's value against a local, importable enum. */
function resolveEnumDefault(
  text: string,
  type: ts.Type,
  ctx: ParseContext,
): EnumRefInfo | undefined {
  const value = parseLiteralValue(text);
  for (const declaration of ctx.localDeclarations.values()) {
    if (declaration.kind !== 'enum' || !declaration.exportName || !declaration.symbol) continue;
    const parts = type.isUnion() ? type.types : [type];
    const matches = parts.some((part) => {
      const symbol = part.getSymbol();
      return (
        symbol === declaration.symbol ||
        symbol?.declarations?.some((d) => declaration.statements.includes(d.parent as never))
      );
    });
    if (!matches) continue;
    for (const [memberName, memberValue] of declaration.enumValues) {
      if (memberValue === value || text === `${declaration.name}.${memberName}`) {
        ctx.current.dependencies.add(declaration.name);
        return { enumName: declaration.name, memberName };
      }
    }
  }
  return undefined;
}

/** The allowed values when a type consists only of literals, ignoring null and undefined. */
function getLiteralValues(type: ts.Type): Set<unknown> | undefined {
  const values = new Set<unknown>();
  for (const part of type.isUnion() ? type.types : [type]) {
    if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) continue;
    if (!part.isStringLiteral() && !part.isNumberLiteral()) return undefined;
    values.add(part.value);
  }
  return values;
}

/** Classify a type for tag compatibility, ignoring null and undefined. */
function categorize(type: ts.Type, ctx: ParseContext): ValueCategory {
  const parts = (type.isUnion() ? type.types : [type]).filter(
    (part) => !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)),
  );
  const categories = new Set(parts.map((part) => categorizePart(part, ctx)));
  return categories.size === 1 ? [...categories][0]! : 'other';
}

function categorizePart(type: ts.Type, ctx: ParseContext): ValueCategory {
  if (type.flags & ts.TypeFlags.Any) return 'any';
  if (type.flags & ts.TypeFlags.StringLike) return 'string';
  if (type.flags & ts.TypeFlags.NumberLike) return 'number';
  if (type.flags & ts.TypeFlags.BigIntLike) return 'bigint';
  if (type.flags & ts.TypeFlags.BooleanLike) return 'boolean';
  if (ctx.checker.isArrayType(type) || ctx.checker.isTupleType(type)) return 'array';
  const symbol = type.getSymbol();
  if (symbol?.declarations?.some((node) => ctx.isGlobalTypesFile(node.getSourceFile()))) {
    const name = symbol.getName();
    if (name === 'Date') return 'date';
    if (COLLECTIONS.has(name)) return 'collection';
  }
  // Branded primitives such as `string & { __brand: 'Id' }`
  if (type.isIntersection()) {
    const primitives = type.types
      .map((part) => categorizePart(part, ctx))
      .filter((category) => category !== 'other');
    return primitives.length === 1 ? primitives[0]! : 'other';
  }
  return 'other';
}
