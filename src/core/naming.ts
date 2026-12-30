/**
 * Convert a TypeScript identifier into camelCase and append `Schema`.
 * Examples:
 *  - `User` -> `userSchema`
 *  - `HTTPRequest` -> `httpRequestSchema`
 *  - `ID` -> `idSchema`
 *  - `APIv2Response` -> `apIv2ResponseSchema`
 *  - `user_profile` -> `userProfileSchema`
 */
export function defaultGetSchemaName(identifier: string): string {
  const cleaned = identifier.replace(/^_+|_+$/g, '');
  if (!cleaned) return 'schema';

  // Handle snake_case / kebab-case segments and PascalCase / acronym transitions
  const words = cleaned
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .split(/[_-]+/)
    .filter(Boolean);

  if (words.length === 0) return 'schema';

  const camel = words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (idx === 0) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');

  return `${camel}Schema`;
}

const VALID_JS_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function formatPropertyKey(key: string): string {
  if (VALID_JS_IDENT.test(key)) return key;
  return quoteString(key);
}

export function quoteString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `'${escaped}'`;
}

export function serializeValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string') return quoteString(value);
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'Number.NaN';
    if (value === Number.POSITIVE_INFINITY) return 'Number.POSITIVE_INFINITY';
    if (value === Number.NEGATIVE_INFINITY) return 'Number.NEGATIVE_INFINITY';
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return `${value}n`;
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeValue(item)).join(', ')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([k, v]) => `${formatPropertyKey(k)}: ${serializeValue(v)}`,
    );
    return `{ ${entries.join(', ')} }`;
  }
  return 'undefined';
}
