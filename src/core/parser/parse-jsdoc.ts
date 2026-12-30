import ts from 'typescript';
import type { PipeActionKind, PipeActionNode, SchemaMetadata } from '../ir';
import type { ObjectMode } from '../types';

export interface ParsedJSDoc {
  actions: PipeActionNode[];
  metadata?: SchemaMetadata;
  comment?: string;
  objectModeOverride?: ObjectMode;
  defaultValue?: unknown;
  hasDefault?: boolean;
}

const FORMAT_MAP: Record<string, PipeActionKind> = {
  email: 'email',
  url: 'url',
  uri: 'url',
  uuid: 'uuid',
  ulid: 'ulid',
  cuid2: 'cuid2',
  nanoid: 'nanoid',
  ipv4: 'ipv4',
  ipv6: 'ipv6',
  digits: 'digits',
  hexcolor: 'hexColor',
  base64: 'base64',
  date: 'isoDate',
  isodate: 'isoDate',
  time: 'isoTime',
  isotime: 'isoTime',
  'date-time': 'isoTimestamp',
  isotimestamp: 'isoTimestamp',
  isodatetime: 'isoDateTime',
};

/**
 * Extract JSDoc metadata, validation tags, defaults, object mode overrides,
 * and raw leading JSDoc block comment for a TypeScript AST node.
 */
export function parseJSDoc(node: ts.Node, sourceFile: ts.SourceFile): ParsedJSDoc {
  const result: ParsedJSDoc = {
    actions: [],
  };

  const fullText = sourceFile.getFullText();
  const commentRanges = ts.getLeadingCommentRanges(fullText, node.getFullStart()) ?? [];
  const jsdocRanges = commentRanges.filter((r) => {
    const text = fullText.slice(r.pos, r.end);
    return text.startsWith('/**') && !text.startsWith('/***');
  });

  if (jsdocRanges.length === 0) {
    return result;
  }

  // Use the closest JSDoc block immediately preceding the node
  const lastRange = jsdocRanges[jsdocRanges.length - 1]!;
  const rawComment = fullText.slice(lastRange.pos, lastRange.end);
  result.comment = rawComment;

  const { summary, tags } = extractJSDocLines(rawComment);
  const metadata: SchemaMetadata = {};
  let hasMetadata = false;

  if (summary) {
    metadata.description = summary;
    hasMetadata = true;
  }

  for (const tag of tags) {
    const name = tag.name.toLowerCase();
    const rest = tag.text.trim();

    switch (name) {
      case 'minimum': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'minValue',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'maximum': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'maxValue',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'exclusiveminimum': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'gtValue',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'exclusivemaximum': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'ltValue',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'multipleof': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'multipleOf',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'integer':
      case 'int': {
        const msg = stripQuotes(rest);
        result.actions.push({
          kind: 'integer',
          ...(msg ? { message: msg } : {}),
        });
        break;
      }
      case 'minlength': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'minLength',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'maxlength': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'maxLength',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'minitems': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'minLength',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'maxitems': {
        const parsed = parseNumberAndMessage(rest);
        if (parsed !== undefined) {
          result.actions.push({
            kind: 'maxLength',
            args: [parsed.value],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'uniqueitems': {
        const msg = stripQuotes(rest);
        result.actions.push({
          kind: 'uniqueItems',
          ...(msg ? { message: msg } : {}),
        });
        break;
      }
      case 'pattern': {
        const parsed = parsePatternAndMessage(rest);
        if (parsed) {
          result.actions.push({
            kind: 'regex',
            args: [{ __regex: true, source: parsed.source, flags: parsed.flags }],
            ...(parsed.message ? { message: parsed.message } : {}),
          });
        }
        break;
      }
      case 'format': {
        const parsed = parseTokenAndMessage(rest);
        if (parsed) {
          const actionKind = FORMAT_MAP[parsed.token.toLowerCase()];
          if (actionKind) {
            result.actions.push({
              kind: actionKind,
              ...(parsed.message ? { message: parsed.message } : {}),
            });
          }
        }
        break;
      }
      case 'default': {
        if (rest.length > 0) {
          result.hasDefault = true;
          result.defaultValue = parseLiteralValue(rest);
        }
        break;
      }
      case 'strict': {
        result.objectModeOverride = 'strictObject';
        break;
      }
      case 'loose': {
        result.objectModeOverride = 'looseObject';
        break;
      }
      case 'title': {
        if (rest.length > 0) {
          metadata.title = stripQuotes(rest);
          hasMetadata = true;
        }
        break;
      }
      case 'description': {
        if (rest.length > 0) {
          metadata.description = stripQuotes(rest);
          hasMetadata = true;
        }
        break;
      }
      case 'example': {
        if (rest.length > 0) {
          if (!metadata.examples) metadata.examples = [];
          metadata.examples.push(parseLiteralValue(rest));
          hasMetadata = true;
        }
        break;
      }
      case 'deprecated': {
        metadata.deprecated = true;
        hasMetadata = true;
        break;
      }
      default:
        break;
    }
  }

  if (hasMetadata) {
    result.metadata = metadata;
  }

  return result;
}

interface RawJSDocTag {
  name: string;
  text: string;
}

const KNOWN_JSDOC_TAGS = new Set([
  'minimum',
  'maximum',
  'exclusiveminimum',
  'exclusivemaximum',
  'multipleof',
  'integer',
  'int',
  'minlength',
  'maxlength',
  'minitems',
  'maxitems',
  'uniqueitems',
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

function splitInlineTags(line: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    // Look for whitespace followed by a known `@tag` token
    if (ch === '@' && i > 0 && /\s/.test(line[i - 1]!)) {
      const m = line.slice(i + 1).match(/^([A-Za-z][A-Za-z0-9_-]*)(?:\s|$)/);
      if (m && KNOWN_JSDOC_TAGS.has(m[1]!.toLowerCase())) {
        const segment = line.slice(start, i).trim();
        if (segment) parts.push(segment);
        start = i;
      }
    }
  }

  const tail = line.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.length > 0 ? parts : [line];
}

function extractJSDocLines(raw: string): { summary?: string; tags: RawJSDocTag[] } {
  const inner = raw.slice(3, -2); // strip /** and */
  const rawLines = inner.split(/\r?\n/).map((line) => line.replace(/^\s*\*\s?/, '').trim());

  const lines: string[] = [];
  for (const line of rawLines) {
    if (line.startsWith('@')) {
      lines.push(...splitInlineTags(line));
    } else {
      lines.push(line);
    }
  }

  const summaryLines: string[] = [];
  const tags: RawJSDocTag[] = [];
  let currentTag: RawJSDocTag | null = null;

  for (const line of lines) {
    const tagMatch = line.match(/^@([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/);
    if (tagMatch) {
      currentTag = {
        name: tagMatch[1]!,
        text: tagMatch[2]?.trim() ?? '',
      };
      tags.push(currentTag);
    } else if (currentTag) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        currentTag.text = currentTag.text ? `${currentTag.text} ${trimmed}` : trimmed;
      }
    } else {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        summaryLines.push(trimmed);
      } else if (summaryLines.length > 0) {
        summaryLines.push('');
      }
    }
  }

  while (summaryLines.length > 0 && summaryLines[summaryLines.length - 1] === '') {
    summaryLines.pop();
  }

  return {
    summary: summaryLines.length > 0 ? summaryLines.join('\n') : undefined,
    tags,
  };
}

function parseNumberAndMessage(text: string): { value: number; message?: string } | undefined {
  const match = text.match(/^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?:\s+([\s\S]+))?$/);
  if (!match) return undefined;
  const num = Number(match[1]);
  if (Number.isNaN(num)) return undefined;
  const msg = match[2] ? stripQuotes(match[2].trim()) : undefined;
  return { value: num, ...(msg ? { message: msg } : {}) };
}

function parseTokenAndMessage(text: string): { token: string; message?: string } | undefined {
  const match = text.match(/^(\S+)(?:\s+([\s\S]+))?$/);
  if (!match) return undefined;
  const msg = match[2] ? stripQuotes(match[2].trim()) : undefined;
  return { token: match[1]!, ...(msg ? { message: msg } : {}) };
}

function parsePatternAndMessage(
  text: string,
): { source: string; flags: string; message?: string } | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  // Handle /regex/flags [message]
  if (trimmed.startsWith('/')) {
    let i = 1;
    let escaped = false;
    while (i < trimmed.length) {
      const ch = trimmed[i]!;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '/') {
        const source = trimmed.slice(1, i);
        const after = trimmed.slice(i + 1);
        const flagMatch = after.match(/^([dgimsuvy]*)(?:\s+([\s\S]+))?$/);
        const flags = flagMatch?.[1] ?? '';
        const msg = flagMatch?.[2] ? stripQuotes(flagMatch[2].trim()) : undefined;
        return { source, flags, ...(msg ? { message: msg } : {}) };
      }
      i++;
    }
  }

  // Handle bare pattern [message]
  const match = trimmed.match(/^(\S+)(?:\s+([\s\S]+))?$/);
  if (!match) return undefined;
  const msg = match[2] ? stripQuotes(match[2].trim()) : undefined;
  return { source: match[1]!, flags: '', ...(msg ? { message: msg } : {}) };
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseLiteralValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (trimmed === 'undefined') return undefined;
  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (/^-?\d+n$/.test(trimmed)) {
    return BigInt(trimmed.slice(0, -1));
  }
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  if (
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export interface RegexDescriptor {
  __regex: true;
  source: string;
  flags: string;
}

export function isRegexDescriptor(value: unknown): value is RegexDescriptor {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__regex' in value &&
    (value as RegexDescriptor).__regex === true
  );
}
