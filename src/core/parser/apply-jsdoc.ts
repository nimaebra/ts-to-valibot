import ts from 'typescript';
import {
  type AnnotatedSchemaNode,
  type DefaultValue,
  type EnumRefInfo,
  type PipeActionKind,
  type PipeActionNode,
  createAnnotated,
  isPrimitive,
  primitive,
} from '../ir';
import { type ParseContext, warn } from './context';
import { fitsType, getBigIntValue } from './literal-fit';
import {
  type ParsedJSDoc,
  parseIsoDate,
  parseJSDoc,
  parseLiteralValue,
  stripQuotes,
} from './parse-jsdoc';

type ValueCategory =
  'string' | 'number' | 'bigint' | 'boolean' | 'date' | 'array' | 'collection' | 'any' | 'other';

const COLLECTIONS = new Set(['Set', 'ReadonlySet', 'Map', 'ReadonlyMap']);

const LIMITS = new Set<PipeActionKind>([
  'minValue',
  'maxValue',
  'gtValue',
  'ltValue',
  'multipleOf',
]);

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
  // Nothing is known about the value when its type could not be converted
  const isChecked = !isPrimitive(schema, 'unknown');
  for (const action of jsdoc.actions) {
    const converted =
      isChecked && fitsLiterals(action, type) ? convertAction(action, category) : undefined;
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

  if (schema.actions.some(({ kind }) => kind !== 'readonly')) exposeNullish(schema, type);

  applyMetadata(schema, jsdoc, type, ctx, node);
  if (jsdoc.objectModeOverride && schema.node.kind === 'object') {
    schema.node.mode = jsdoc.objectModeOverride;
  }
}

/** Checks can't run on `null`, so keep them inside when a referenced schema is nullable. */
function exposeNullish(schema: AnnotatedSchemaNode, type: ts.Type): void {
  if (schema.node.kind !== 'ref' || !type.isUnion()) return;
  const has = (flag: ts.TypeFlags) => type.types.some((part) => part.flags & flag);
  const nullish = [
    ...(has(ts.TypeFlags.Null) ? [primitive('null')] : []),
    ...(has(ts.TypeFlags.Undefined) ? [primitive('undefined')] : []),
  ];
  if (nullish.length === 0) return;
  const inner = createAnnotated(schema.node);
  const value = createAnnotated({ kind: 'wrapper', wrapper: 'nonNullish', inner });
  schema.node = { kind: 'union', options: [value, ...nullish] };
}

/** Apply `@title`, `@description`, `@example`, and `@deprecated`. */
export function applyMetadata(
  schema: AnnotatedSchemaNode,
  jsdoc: ParsedJSDoc,
  type: ts.Type,
  ctx: ParseContext,
  node: ts.Node,
): void {
  if (!jsdoc.metadata) return;
  const { examples: _parsed, ...metadata } = jsdoc.metadata;

  // Valibot types examples like the schema's output, so others would break the generated file
  const examples: unknown[] = [];
  for (const text of jsdoc.exampleTexts ?? []) {
    const example = convertLiteral(text, type, ctx, () => false);
    const value = example && 'enumRef' in example ? getEnumValue(example.enumRef, ctx) : example;
    if (value) {
      examples.push(value.value);
    } else {
      const typeName = ctx.checker.typeToString(type);
      const message = `The @example is not a valid "${typeName}" and was ignored.`;
      warn(ctx, node, 'INVALID_EXAMPLE', message);
    }
  }

  const result = { ...schema.metadata, ...metadata, ...(examples.length > 0 ? { examples } : {}) };
  if (Object.keys(result).length > 0) schema.metadata = result;
}

/** Numeric enum members can be written as numbers; string members only exist by name. */
function getEnumValue(
  { enumName, memberName }: EnumRefInfo,
  ctx: ParseContext,
): { value: number } | undefined {
  const value = ctx.localDeclarations.get(enumName)?.enumValues.get(memberName);
  return typeof value === 'number' ? { value } : undefined;
}

/** A limit on a union of literals must be one of them, because Valibot types it like the input. */
function fitsLiterals({ kind, args }: PipeActionNode, type: ts.Type): boolean {
  if (!LIMITS.has(kind)) return true;
  const literals = getLiteralValues(type);
  const limit = args?.[0];
  if (!literals || typeof limit !== 'number') return true;
  return literals.has(limit) || (Number.isInteger(limit) && literals.has(BigInt(limit)));
}

function convertAction(
  action: PipeActionNode,
  category: ValueCategory,
): PipeActionNode | undefined {
  const isSupported = getSupportedCategories(action.kind).includes(category);
  // The check for unique items needs to know that the value is an array
  if (!isSupported && (category !== 'any' || action.kind === 'uniqueItems')) return undefined;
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
  const resolved = convertLiteral(jsdoc.defaultText, type, ctx, createDefaultLookup(ctx));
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

/** Find out whether a property has a `@default` that is used, and not ignored as invalid. */
function createDefaultLookup(ctx: ParseContext): (property: ts.Symbol) => boolean {
  const results = new Map<ts.Symbol, boolean>();
  const hasDefault = (property: ts.Symbol): boolean => {
    const known = results.get(property);
    if (known !== undefined) return known;
    // A default that needs itself would never end
    results.set(property, false);
    const declaration = property.valueDeclaration;
    if (!declaration || !ts.isPropertySignature(declaration)) return false;
    const { defaultText } = parseJSDoc(declaration);
    const type = ctx.checker.getTypeOfSymbol(property);
    const result =
      defaultText !== undefined && convertLiteral(defaultText, type, ctx, hasDefault) !== undefined;
    results.set(property, result);
    return result;
  };
  return hasDefault;
}

/** Interpret tag text as a value of the given type, or return undefined if it isn't one. */
function convertLiteral(
  text: string,
  type: ts.Type,
  ctx: ParseContext,
  hasDefault: (property: ts.Symbol) => boolean,
): DefaultValue | undefined {
  const enumRef = resolveEnumDefault(text, type, ctx);
  if (enumRef) return { enumRef };

  const value = parseLiteralValue(text);
  const fits = (candidate: unknown) => fitsType(candidate, type, ctx, { hasDefault });
  if (value === null && fits(null)) return { value };

  switch (categorize(type, ctx)) {
    case 'string': {
      const string = typeof value === 'string' ? value : stripQuotes(text);
      return fits(string) ? { value: string } : undefined;
    }
    case 'bigint': {
      const bigint = Number.isInteger(value) ? BigInt(value as number) : value;
      return bigint !== undefined && fits(bigint) ? { value: bigint } : undefined;
    }
    case 'date': {
      const date = parseIsoDate(stripQuotes(text));
      return date ? { value: date } : undefined;
    }
    case 'any':
      return { value };
    default: {
      // Text that isn't a literal is returned as it is, which doesn't make it a string value
      const isText = typeof value === 'string' && !/^["'`]/.test(text.trim());
      return value !== undefined && !isText && fits(value) ? { value } : undefined;
    }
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
  for (const member of type.isUnion() ? type.types : [type]) {
    if (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) continue;
    // Look inside branded literals
    const part = member.isIntersection()
      ? (member.types.find((inner) => !(inner.flags & ts.TypeFlags.Object)) ?? member)
      : member;
    const value =
      part.isStringLiteral() || part.isNumberLiteral() ? part.value : getBigIntValue(part);
    if (value === undefined) return undefined;
    values.add(value);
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
      .filter((category) => ['string', 'number', 'bigint', 'boolean'].includes(category));
    return primitives.length === 1 ? primitives[0]! : 'other';
  }
  return 'other';
}
