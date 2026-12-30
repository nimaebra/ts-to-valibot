/**
 * Convert a TypeScript identifier into camelCase and append `Schema`.
 * Examples:
 *  - `User` -> `userSchema`
 *  - `HTTPRequest` -> `httpRequestSchema`
 *  - `ID` -> `idSchema`
 *  - `user_profile` -> `userProfileSchema`
 */
export function defaultGetSchemaName(identifier: string): string {
  const cleaned = identifier.replaceAll(/^_+|_+$/g, '');
  if (!cleaned) return 'schema';

  // Handle snake_case / kebab-case segments and PascalCase / acronym transitions
  const words = cleaned
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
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

const VALID_JS_IDENT = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;

export function isValidIdentifier(name: string): boolean {
  return VALID_JS_IDENT.test(name);
}

export function formatPropertyKey(key: string): string {
  // A plain `__proto__` key would set the prototype instead of defining a property
  if (key === '__proto__') return "['__proto__']";
  if (VALID_JS_IDENT.test(key)) return key;
  return quoteString(key);
}

export function quoteString(value: string): string {
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll("'", "\\'")
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t')
    .replaceAll(
      /[\p{Cc}\u2028\u2029]/gu,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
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
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return `${value}n`;
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeValue(item)).join(', ')}]`;
  }
  if (value instanceof Date) return `new Date('${value.toISOString()}')`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([k, v]) => `${formatPropertyKey(k)}: ${serializeValue(v)}`,
    );
    return `{ ${entries.join(', ')} }`;
  }
  return 'undefined';
}
