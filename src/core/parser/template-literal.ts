import ts from 'typescript';

const NUMBER =
  String.raw`(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?` +
  String.raw`|0[xX][\da-fA-F]+|0[oO][0-7]+|0[bB][01]+)`;
const BIGINT = String.raw`-?(?:0|[1-9]\d*|0[xX][\da-fA-F]+|0[oO][0-7]+|0[bB][01]+)`;

/** Build a regex for a template literal type, or return undefined if a part can't be expressed. */
export function createTemplateLiteralRegex(type: ts.TemplateLiteralType): RegExp | undefined {
  const pattern = createPattern(type);
  return pattern === undefined ? undefined : new RegExp(`^${pattern}$`);
}

function createPattern(type: ts.Type): string | undefined {
  if (type.flags & (ts.TypeFlags.String | ts.TypeFlags.Any)) return String.raw`[\s\S]*`;
  if (type.flags & ts.TypeFlags.Number) return NUMBER;
  if (type.flags & ts.TypeFlags.BigInt) return BIGINT;
  if (!(type.flags & ts.TypeFlags.TemplateLiteral)) return undefined;

  const { texts, types } = type as ts.TemplateLiteralType;
  let pattern = escapeRegex(texts[0]!);
  for (const [index, part] of types.entries()) {
    const partPattern = createPattern(part);
    if (partPattern === undefined) return undefined;
    pattern += partPattern + escapeRegex(texts[index + 1]!);
  }
  return pattern;
}

function escapeRegex(text: string): string {
  return text.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);
}
