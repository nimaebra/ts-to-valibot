import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { accepts, generateModule } from '../helpers/schemas';

/** Generate one property with a JSDoc comment, on the same line as the property. */
function generateProperty(tags: string, type: string, isOptional = false) {
  const source = `
    export enum E { A = 'a', B = 'b' }
    export interface Model { /** ${tags} */ value${isOptional ? '?' : ''}: ${type} }
  `;
  const { schemas, warnings, code } = generateModule(source);
  return {
    warnings,
    code,
    accepts: (value: unknown) => accepts(schemas.modelSchema, { value }),
    parseDefault: () =>
      (schemas.modelSchema!['~run']({ value: {} }, {}) as { value: { value: unknown } }).value
        .value,
  };
}

describe('validation tags', () => {
  it.each<{ tags: string; type: string; valid: unknown[]; invalid: unknown[] }>([
    { tags: '@minimum 1 @maximum 3', type: 'number', valid: [1, 3], invalid: [0.9, 3.1] },
    { tags: '@minimum .5', type: 'number', valid: [0.5], invalid: [0.4] },
    { tags: '@minimum -1e3', type: 'number', valid: [-1000], invalid: [-1001] },
    {
      tags: '@exclusiveMinimum 0 @exclusiveMaximum 1',
      type: 'number',
      valid: [0.5],
      invalid: [0, 1],
    },
    { tags: '@multipleOf 5 @integer', type: 'number', valid: [10], invalid: [3] },
    { tags: '@minimum 1', type: 'bigint', valid: [1n], invalid: [0n] },
    {
      tags: '@minimum 2020-01-01',
      type: 'Date',
      valid: [new Date('2020-01-01')],
      invalid: [new Date('2019-12-31')],
    },
    { tags: '@minLength 2 @maxLength 3', type: 'string', valid: ['ab'], invalid: ['a', 'abcd'] },
    { tags: '@minItems 1 @maxItems 2', type: 'string[]', valid: [['a']], invalid: [[]] },
    { tags: '@uniqueItems', type: 'number[]', valid: [[1, 2]], invalid: [[1, 1]] },
    { tags: '@minLength 2', type: 'string | null', valid: [null, 'ab'], invalid: ['a'] },
    { tags: '@pattern ^a/b$', type: 'string', valid: ['a/b'], invalid: ['ab'] },
    { tags: '@pattern /^[/]+$/i Slashes', type: 'string', valid: ['//'], invalid: ['a'] },
    { tags: '@format email', type: 'string', valid: ['a@example.com'], invalid: ['a'] },
    { tags: '@format ip', type: 'string', valid: ['127.0.0.1', '::1'], invalid: ['1'] },
    { tags: '@format date', type: 'string', valid: ['2020-01-31'], invalid: ['31.1.2020'] },
    { tags: '@format hexcolor', type: 'string', valid: ['#fff'], invalid: ['fff'] },
    { tags: '@format rfcEmail', type: 'string', valid: ['a@example.com'], invalid: ['a'] },
    { tags: '@format slug', type: 'string', valid: ['a-b'], invalid: ['a b'] },
    { tags: '@format creditCard', type: 'string', valid: ['4242424242424242'], invalid: ['1'] },
    { tags: '@format bic', type: 'string', valid: ['DEUTDEFF'], invalid: ['1'] },
    { tags: '@format imei', type: 'string', valid: ['490154203237518'], invalid: ['1'] },
    { tags: '@format mac48', type: 'string', valid: ['00:1A:2B:3C:4D:5E'], invalid: ['1'] },
    { tags: '@format mac64', type: 'string', valid: ['00:1A:2B:3C:4D:5E:6F:70'], invalid: ['1'] },
    { tags: '@format octal', type: 'string', valid: ['0o17'], invalid: ['9'] },
    { tags: '@format isoTimeSecond', type: 'string', valid: ['10:20:30'], invalid: ['10:20'] },
    { tags: '@format isoWeek', type: 'string', valid: ['2020-W10'], invalid: ['2020-10'] },
    {
      tags: '@minItems 1 @maxItems 2',
      type: 'Set<number>',
      valid: [new Set([1])],
      invalid: [new Set(), new Set([1, 2, 3])],
    },
    {
      tags: '@minLength 1 "Too small"',
      type: 'ReadonlyMap<string, number> | null',
      valid: [new Map([['a', 1]]), null],
      invalid: [new Map()],
    },
    { tags: '@minLength 0', type: 'string', valid: [''], invalid: [1] },
  ])('applies "$tags" to $type', ({ tags, type, valid, invalid }) => {
    const property = generateProperty(tags, type);
    expect(property.warnings).toEqual([]);
    for (const value of valid) expect(property.accepts(value)).toBe(true);
    for (const value of invalid) expect(property.accepts(value)).toBe(false);
  });

  it('validates repeatedly with a global regex', () => {
    const property = generateProperty('@pattern /^a+$/g', 'string');
    expect([property.accepts('aa'), property.accepts('aa')]).toEqual([true, true]);
  });

  it.each([
    ['@pattern /[/', 'string', 'INVALID_PATTERN'],
    ['@pattern /a/zz', 'string', 'INVALID_PATTERN'],
    ['@pattern', 'string', 'INVALID_PATTERN'],
    ['@minimum abc', 'number', 'INVALID_TAG_VALUE'],
    ['@minimum 2020-99-99', 'Date', 'INVALID_TAG_VALUE'],
    ['@minLength -1', 'string', 'INVALID_TAG_VALUE'],
    ['@maxItems 1.5', 'string[]', 'INVALID_TAG_VALUE'],
    ['@minLength 2020-01-01', 'string', 'INVALID_TAG_VALUE'],
    ['@multipleOf 0', 'number', 'INVALID_TAG_VALUE'],
    ['@multipleOf', 'number', 'INVALID_TAG_VALUE'],
    ['@default []', 'Set<string>', 'INVALID_DEFAULT'],
    ['@format phone', 'string', 'UNKNOWN_FORMAT'],
    ['@minimum 1', 'string', 'INCOMPATIBLE_TAG'],
    ['@minimum 1.5', 'bigint', 'INCOMPATIBLE_TAG'],
    ['@minimum 2020-01-01', 'number', 'INCOMPATIBLE_TAG'],
    ['@minLength 1', 'number', 'INCOMPATIBLE_TAG'],
    ['@format email', 'string[]', 'INCOMPATIBLE_TAG'],
    ['@uniqueItems', 'string', 'INCOMPATIBLE_TAG'],
    ['@integer', '{ a: string }', 'INCOMPATIBLE_TAG'],
  ])('ignores "%s" on %s with a warning', (tags, type, code) => {
    expect(generateProperty(tags, type).warnings).toEqual([code]);
  });
});

describe('@default', () => {
  it.each<[string, string, unknown]>([
    ['x', 'string', 'x'],
    ['"quoted"', 'string', 'quoted'],
    ['5', 'string', '5'],
    ['-5', 'number', -5],
    ['false', 'boolean', false],
    ['10', 'bigint', 10n],
    ['10n', 'bigint', 10n],
    ['null', 'string | null', null],
    ['["a"]', 'string[]', ['a']],
    ['{ a: 1 }', '{ a: number }', { a: 1 }],
    ['2020-01-01', 'Date', new Date('2020-01-01')],
    ['a', "'a' | 'b'", 'a'],
    ['1', '1 | 2', 1],
    ['E.B', 'E', 'b'],
    ['a', 'E | null', 'a'],
    ['1', 'string | number', 1],
    ['anything', 'any', 'anything'],
  ])('uses %s for %s', (text, type, expected) => {
    for (const isOptional of [true, false]) {
      const property = generateProperty(`@default ${text}`, type, isOptional);
      expect(property.warnings).toEqual([]);
      expect(property.parseDefault()).toEqual(expected);
    }
  });

  it.each([
    ['foo', 'number'],
    ['1.5', 'bigint'],
    ['yes', 'boolean'],
    ['tomorrow', 'Date'],
    ['a', 'string[]'],
    ['c', "'a' | 'b'"],
    ['3', '1 | 2'],
    ['foo', '{ a: number }'],
  ])('ignores %s for %s with a warning', (text, type) => {
    expect(generateProperty(`@default ${text}`, type).warnings).toEqual(['INVALID_DEFAULT']);
  });

  it('works on readonly, recursive, and referenced types', () => {
    const { schemas } = generateModule(`
      export interface Node { /** @default 1 */ readonly size: number; next?: Node }
      export interface Holder { node: Node }
    `);
    expect(accepts(schemas.holderSchema, { node: { next: {} } })).toBe(true);
  });
});

describe('comment placement and text', () => {
  it('ignores a comment that trails the previous property', () => {
    const { code } = generateModule(`
      export interface A {
        a: string; /** @minLength 3 */
        b: string; /** @minLength 2 */ c: string;
      }
    `);
    expect(code).not.toContain('minLength(3)');
    expect(code).toContain('c: v.pipe(v.string(), v.minLength(2))');
  });

  it('uses the closest of several comments', () => {
    const { code } = generateModule(`
      /** File header */
      /** The model */
      export interface A { a: string }
    `);
    expect(code).toContain("v.description('The model')");
  });

  it('applies tags on type aliases, enums, generics, and inherited properties', () => {
    const { code, schemas } = generateModule(`
      /** @minLength 2 */
      export type Name = string;
      /** The role */
      export enum Role { A }
      interface Box<T> { /** @maxItems 1 */ items: T[] }
      export interface Names extends Box<Name> { id: 1 }
    `);
    expect(accepts(schemas.nameSchema, 'a')).toBe(false);
    expect(code).toContain("v.pipe(v.enum(Role), v.description('The role'))");
    expect(accepts(schemas.namesSchema, { id: 1, items: ['aa'] })).toBe(true);
    expect(accepts(schemas.namesSchema, { id: 1, items: ['aa', 'bb'] })).toBe(false);
  });

  it('keeps apostrophes, quotes, and line breaks in text intact', () => {
    const { schemas } = generateModule(`
      /**
       * User's "best"
       * name \\\\ alias
       * @title "It's \\"quoted\\""
       * @minLength 2 Don't be short
       */
      export type Name = string;
    `);
    const pipe = (schemas.nameSchema as unknown as { pipe: Record<string, unknown>[] }).pipe;
    expect(pipe).toEqual([
      expect.objectContaining({ type: 'string' }),
      expect.objectContaining({ type: 'min_length', message: "Don't be short" }),
      expect.objectContaining({ title: 'It\'s "quoted"' }),
      expect.objectContaining({ description: 'User\'s "best"\nname \\\\ alias' }),
    ]);
  });

  it('supports @strict and @loose on interfaces', () => {
    const { schemas } = generateModule(`
      /** @strict */ export interface S { a: 1 }
      /** @loose */ export interface L { a: 1 }
    `);
    expect(accepts(schemas.sSchema, { a: 1, b: 1 })).toBe(false);
    expect(accepts(schemas.lSchema, { a: 1, b: 1 })).toBe(true);
  });

  it('ignores defaults and examples that do not fit the type', () => {
    const { warnings, code } = generateModule(`
      export interface A {
        /** @default 1 */ a: { x: number };
        /** @default {} */ b: { x: number };
        /** @default [1] */ c: string[];
        /** @default null */ d: URL;
        /** @default {"x":1,"y":2} */ e: { x: number };
        /** @example const a = make(); */ f: number;
        /** @example 1 */ g: Map<string, 1>;
      }
    `);
    expect(warnings).toEqual([
      ...Array.from({ length: 5 }, () => 'INVALID_DEFAULT'),
      ...Array.from({ length: 2 }, () => 'INVALID_EXAMPLE'),
    ]);
    expect(code).not.toContain('v.optional');
    expect(code).not.toContain('v.examples');
  });

  it('accepts defaults and examples for structured types', () => {
    const { schemas, warnings, code } = generateModule(`
      export enum Level { Low = 1 }
      export interface A {
        /** @default {} */ a: { /** @default 1 */ x: number; y?: string };
        /** @default ["a", 1, 2] */ b: [string, ...number[]];
        /** @default {"k":[1]} */ c: Record<string, number[]>;
        /** @default "a" */ d: string | number;
        /** @default a */ e: \`a\${string}\` & { __brand: 1 };
        /** @default 2n */ f: 2n | 3n;
        /** @example 1 */ g?: string;
        /** @example 2020-01-01 */ h?: Date;
        /** @example Level.Low */ i?: Level;
      }
    `);
    expect(warnings).toEqual(['TEMPLATE_LITERAL_APPROX', 'BRANDED_TYPE_APPROX']);
    expect(v.parse(schemas.aSchema!, {})).toEqual({
      a: { x: 1 },
      b: ['a', 1, 2],
      c: { k: [1] },
      d: 'a',
      e: 'a',
      f: 2n,
    });
    expect(code).toContain("v.examples(['1'])");
    expect(code).toContain("v.examples([new Date('2020-01-01T00:00:00.000Z')])");
    expect(code).toContain('v.examples([1])');
  });

  it('ignores checks that cannot apply to literals, any, or unresolved types', () => {
    const { warnings } = generateModule(`
      export interface A {
        /** @minimum 1 */ a: 2n;
        /** @uniqueItems */ b: any;
        /** @minLength 1 */ c: Missing;
        /** @minimum 2 */ d: 1 | 2;
      }
    `);
    expect(warnings.toSorted()).toEqual([
      'INCOMPATIBLE_TAG',
      'INCOMPATIBLE_TAG',
      'INCOMPATIBLE_TAG',
      'UNRESOLVED_TYPE_REF',
    ]);
  });

  it('applies checks to references that can be null', () => {
    const { schemas } = generateModule(`
      type Tags = string[] | null;
      export interface A { /** @minItems 1 @uniqueItems */ tags: Tags; /** @maxItems 1 */ b?: Tags }
    `);
    expect(accepts(schemas.aSchema, { tags: null, b: null })).toBe(true);
    expect(accepts(schemas.aSchema, { tags: ['a'] })).toBe(true);
    expect(accepts(schemas.aSchema, { tags: [] })).toBe(false);
    expect(accepts(schemas.aSchema, { tags: ['a', 'a'] })).toBe(false);
    expect(accepts(schemas.aSchema, { tags: null, b: ['a', 'b'] })).toBe(false);
  });
});
