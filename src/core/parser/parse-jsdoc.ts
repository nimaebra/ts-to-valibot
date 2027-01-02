import ts from 'typescript';
import type { PipeActionKind, PipeActionNode, SchemaMetadata } from '../ir';
import type { ObjectMode } from '../types';

export interface ParsedJSDoc {
  actions: PipeActionNode[];
  metadata?: SchemaMetadata;
  comment?: string;
  objectModeOverride?: ObjectMode;
  /** Raw text of the `@default` tag, interpreted once the target type is known */
  defaultText?: string;
  /** Raw text of each `@example` tag, interpreted like the default */
  exampleTexts?: string[];
  /** Tags that were recognised but could not be used */
  problems: JSDocProblem[];
}

export interface JSDocProblem {
  code: 'INVALID_TAG_VALUE' | 'INVALID_PATTERN' | 'UNKNOWN_FORMAT';
  message: string;
}

const FORMAT_MAP = new Map<string, PipeActionKind>([
  ['email', 'email'],
  ['url', 'url'],
  ['uri', 'url'],
  ['uuid', 'uuid'],
  ['ulid', 'ulid'],
  ['cuid2', 'cuid2'],
  ['nanoid', 'nanoid'],
  ['ip', 'ip'],
  ['ipv4', 'ipv4'],
  ['ipv6', 'ipv6'],
  ['mac', 'mac'],
  ['emoji', 'emoji'],
  ['decimal', 'decimal'],
  ['hexadecimal', 'hexadecimal'],
  ['digits', 'digits'],
  ['hexcolor', 'hexColor'],
  ['base64', 'base64'],
  ['date', 'isoDate'],
  ['isodate', 'isoDate'],
  ['time', 'isoTime'],
  ['isotime', 'isoTime'],
  ['date-time', 'isoTimestamp'],
  ['isotimestamp', 'isoTimestamp'],
  ['isodatetime', 'isoDateTime'],
  ['rfcemail', 'rfcEmail'],
  ['slug', 'slug'],
  ['creditcard', 'creditCard'],
  ['bic', 'bic'],
  ['imei', 'imei'],
  ['mac48', 'mac48'],
  ['mac64', 'mac64'],
  ['octal', 'octal'],
  ['isotimesecond', 'isoTimeSecond'],
  ['isoweek', 'isoWeek'],
]);

/** Tags that take a value plus an optional message. */
const VALUE_TAGS = new Map<string, PipeActionKind>([
  ['minimum', 'minValue'],
  ['maximum', 'maxValue'],
  ['exclusiveminimum', 'gtValue'],
  ['exclusivemaximum', 'ltValue'],
  ['multipleof', 'multipleOf'],
  ['minlength', 'minLength'],
  ['maxlength', 'maxLength'],
  ['minitems', 'minLength'],
  ['maxitems', 'maxLength'],
]);

/** Tags that only take an optional message. */
const FLAG_TAGS = new Map<string, PipeActionKind>([
  ['integer', 'integer'],
  ['int', 'integer'],
  ['uniqueitems', 'uniqueItems'],
]);

const KNOWN_JSDOC_TAGS = new Set([
  ...VALUE_TAGS.keys(),
  ...FLAG_TAGS.keys(),
  'pattern',
  'format',
  'default',
  'strict',
  'loose',
  'title',
  'description',
  'example',
  'deprecated',
]);

/**
 * Read the JSDoc block attached to a node: validation tags, metadata, `@default`,
 * and object mode overrides.
 */
export function parseJSDoc(node: ts.Node): ParsedJSDoc {
  const result: ParsedJSDoc = { actions: [], problems: [] };

  const rawComment = findJSDocBlock(node);
  if (!rawComment) return result;
  result.comment = rawComment;

  const { summary, tags } = extractJSDocLines(rawComment);
  const metadata: SchemaMetadata = {};
  if (summary) metadata.description = summary;

  for (const tag of tags) {
    const name = tag.name.toLowerCase();
    const rest = tag.text.trim();

    const valueKind = VALUE_TAGS.get(name);
    if (valueKind) {
      const { token, message } = parseTokenAndMessage(rest);
      const value = parseTagValue(token);
      const requirement = getUnmetRequirement(valueKind, value);
      if (requirement) {
        result.problems.push({
          code: 'INVALID_TAG_VALUE',
          message: `@${tag.name} needs ${requirement}, but got "${token}".`,
        });
      } else {
        result.actions.push(createAction(valueKind, message, [value]));
      }
      continue;
    }

    const flagKind = FLAG_TAGS.get(name);
    if (flagKind) {
      result.actions.push(createAction(flagKind, stripQuotes(rest)));
      continue;
    }

    switch (name) {
      case 'pattern': {
        const parsed = parsePatternAndMessage(rest);
        if ('error' in parsed) {
          result.problems.push({ code: 'INVALID_PATTERN', message: parsed.error });
          break;
        }
        result.actions.push(createAction('regex', parsed.message, [parsed.regex]));
        break;
      }
      case 'format': {
        const { token, message } = parseTokenAndMessage(rest);
        const actionKind = FORMAT_MAP.get(token.toLowerCase());
        if (actionKind) {
          result.actions.push(createAction(actionKind, message));
        } else {
          result.problems.push({
            code: 'UNKNOWN_FORMAT',
            message: `Unknown @format "${token}" was ignored.`,
          });
        }
        break;
      }
      case 'default':
        if (rest) result.defaultText = rest;
        break;
      case 'strict':
        result.objectModeOverride = 'strictObject';
        break;
      case 'loose':
        result.objectModeOverride = 'looseObject';
        break;
      case 'title':
        if (rest) metadata.title = stripQuotes(rest);
        break;
      case 'description':
        if (rest) metadata.description = stripQuotes(rest);
        break;
      case 'example':
        if (rest) {
          metadata.examples ??= [];
          metadata.examples.push(parseLiteralValue(rest));
          result.exampleTexts ??= [];
          result.exampleTexts.push(rest);
        }
        break;
      case 'deprecated':
        metadata.deprecated = true;
        break;
      default:
        break;
    }
  }

  if (Object.keys(metadata).length > 0) result.metadata = metadata;
  return result;
}

/** Return the text of the JSDoc block closest to a node. */
function findJSDocBlock(node: ts.Node): string | undefined {
  const { text } = node.getSourceFile();
  // TypeScript sees a comment on the same line as the previous token as trailing that token,
  // and doesn't attach it: `{ /** @minLength 3 */ name: string }`
  const sameLine = (ts.getTrailingCommentRanges(text, node.pos) ?? []).filter(
    (range) => !/[\r\n]/.test(text.slice(range.end, node.getStart())),
  );
  return [...sameLine, ...(ts.getLeadingCommentRanges(text, node.pos) ?? [])]
    .map((range) => text.slice(range.pos, range.end))
    .findLast((comment) => comment.startsWith('/**') && comment !== '/**/');
}

function createAction(
  kind: PipeActionKind,
  message: string | undefined,
  args?: unknown[],
): PipeActionNode {
  return { kind, ...(args ? { args } : {}), ...(message ? { message } : {}) };
}

interface RawJSDocTag {
  name: string;
  text: string;
}

/** Split `@minimum 0 @maximum 10` into one entry per known tag, ignoring quoted text. */
function splitInlineTags(line: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | undefined;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      continue;
    }
    // Only treat a quote as opening after whitespace, so apostrophes ("can't") are left alone
    if ((ch === '"' || ch === "'") && /[\s[{,:(]/.test(line[i - 1] ?? ' ')) {
      if (line.includes(ch, i + 1)) quote = ch;
      continue;
    }
    if (ch === '@' && i > start && /\s/.test(line[i - 1]!)) {
      const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s|$)/.exec(line.slice(i + 1));
      if (match && KNOWN_JSDOC_TAGS.has(match[1]!.toLowerCase())) {
        parts.push(line.slice(start, i).trim());
        start = i;
      }
    }
  }

  parts.push(line.slice(start).trim());
  return parts.filter(Boolean);
}

function extractJSDocLines(raw: string): { summary?: string; tags: RawJSDocTag[] } {
  const lines = raw
    .slice(3, -2)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, '').trim())
    .flatMap((line) => (line ? splitInlineTags(line) : ['']));

  const summaryLines: string[] = [];
  const tags: RawJSDocTag[] = [];
  let currentTag: RawJSDocTag | undefined;

  for (const line of lines) {
    const tagMatch = /^@([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(line);
    if (tagMatch) {
      currentTag = { name: tagMatch[1]!, text: tagMatch[2] ?? '' };
      tags.push(currentTag);
    } else if (!currentTag) {
      summaryLines.push(line);
    } else if (line) {
      currentTag.text = `${currentTag.text} ${line}`.trim();
    }
  }

  const summary = summaryLines.join('\n').trim();
  return { ...(summary ? { summary } : {}), tags };
}

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/;

function parseTagValue(token: string): number | Date | undefined {
  if (NUMBER_PATTERN.test(token)) return Number(token);
  return parseIsoDate(token);
}

/** Describe what a tag needs when its value is invalid. */
function getUnmetRequirement(
  kind: PipeActionKind,
  value: number | Date | undefined,
): string | undefined {
  switch (kind) {
    case 'minLength':
    case 'maxLength':
      return Number.isInteger(value) && (value as number) >= 0 ? undefined : 'a whole number';
    case 'multipleOf':
      return typeof value === 'number' && value > 0 ? undefined : 'a positive number';
    default:
      return value === undefined ? 'a number or an ISO date' : undefined;
  }
}

export function parseIsoDate(text: string): Date | undefined {
  if (!ISO_DATE_PATTERN.test(text)) return undefined;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function parseTokenAndMessage(text: string): { token: string; message?: string } {
  const match = /^(\S*)\s*([\s\S]*)$/.exec(text)!;
  const message = stripQuotes(match[2]!);
  return { token: match[1]!, ...(message ? { message } : {}) };
}

function parsePatternAndMessage(
  text: string,
): { regex: RegExp; message?: string } | { error: string } {
  if (!text) return { error: '@pattern needs a regular expression.' };

  let source: string;
  let flags = '';
  let message: string | undefined;

  const end = text.startsWith('/') ? findRegexEnd(text) : -1;
  if (end > 0) {
    source = text.slice(1, end);
    ({ token: flags, message } = parseTokenAndMessage(text.slice(end + 1)));
  } else {
    ({ token: source, message } = parseTokenAndMessage(text));
  }

  try {
    // `g` and `y` make RegExp.test() stateful, which breaks repeated validation
    const regex = new RegExp(source, flags.replaceAll(/[gy]/g, ''));
    return { regex, ...(message ? { message } : {}) };
  } catch (error) {
    return { error: `@pattern was ignored: ${(error as Error).message}.` };
  }
}

/** Find the slash that closes a regex literal, skipping escapes and character classes. */
function findRegexEnd(text: string): number {
  let inClass = false;
  for (let i = 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') i++;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) return i;
  }
  return -1;
}

export function stripQuotes(value: string): string {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if (trimmed.length >= 2 && (quote === '"' || quote === "'") && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1).replaceAll(/\\(["'\\])/g, '$1');
  }
  return trimmed;
}

/** Interpret tag text as a JavaScript literal, or return it unchanged as a string. */
export function parseLiteralValue(raw: string): unknown {
  const text = raw.trim();
  const source = ts.createSourceFile('literal.ts', `(${text}\n)`, ts.ScriptTarget.ES2022);
  const { parseDiagnostics } = source as unknown as { parseDiagnostics: unknown[] };
  const statement = source.statements[0];

  if (
    parseDiagnostics.length === 0 &&
    source.statements.length === 1 &&
    statement &&
    ts.isExpressionStatement(statement)
  ) {
    const literal = evaluateLiteral(statement.expression);
    if (literal) return literal.value;
  }
  return text;
}

function evaluateLiteral(node: ts.Expression): { value: unknown } | undefined {
  if (ts.isParenthesizedExpression(node)) return evaluateLiteral(node.expression);
  if (ts.isStringLiteralLike(node)) return { value: node.text };
  if (ts.isNumericLiteral(node)) return { value: Number(node.text) };
  if (ts.isBigIntLiteral(node)) return { value: BigInt(node.text.slice(0, -1)) };
  if (ts.isPrefixUnaryExpression(node)) {
    const operand = evaluateLiteral(node.operand)?.value;
    if (node.operator === ts.SyntaxKind.PlusToken && typeof operand === 'number') {
      return { value: operand };
    }
    if (
      node.operator === ts.SyntaxKind.MinusToken &&
      (typeof operand === 'number' || typeof operand === 'bigint')
    ) {
      return { value: -operand };
    }
    return undefined;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
  if (node.kind === ts.SyntaxKind.NullKeyword) return { value: null };
  if (ts.isIdentifier(node) && node.text === 'undefined') return { value: undefined };
  if (ts.isArrayLiteralExpression(node)) {
    const items = node.elements.map(evaluateLiteral);
    if (items.includes(undefined)) return undefined;
    return { value: items.map((item) => item!.value) };
  }
  if (ts.isObjectLiteralExpression(node)) {
    const entries: [string, unknown][] = [];
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name)) {
        return undefined;
      }
      const value = evaluateLiteral(property.initializer);
      if (!value) return undefined;
      entries.push([(property.name as ts.Identifier | ts.StringLiteral).text, value.value]);
    }
    return { value: Object.fromEntries(entries) };
  }
  return undefined;
}
