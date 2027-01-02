import { describe, expect, it } from 'vitest';
import type { CheckedSchema } from '../../src/core/validator/generate-test-file';
import { verifyTypesInMemory } from '../../src/core/validator/verify-types';

const SCHEMA: CheckedSchema = {
  sourceName: 'Person',
  schemaName: 'personSchema',
  exported: true,
  isRecursive: false,
  kind: 'interface',
};

function verify(schemaBody: string, info: Partial<CheckedSchema> = {}, strict = false) {
  return verifyTypesInMemory({
    sourceText: 'export interface Person { name: string; age?: number }',
    schemaCode: `import * as v from 'valibot';\n${schemaBody}`,
    schemas: [{ ...SCHEMA, ...info }],
    validationMode: strict ? 'strict' : 'assignable',
    locations: new Map([['Person', { line: 7, column: 3 }]]),
  });
}

const object = (entries: string) => `export const personSchema = v.object({ ${entries} });`;

describe('verifyTypesInMemory', () => {
  it('accepts matching schemas in both modes', () => {
    const code = object('name: v.string(), age: v.optional(v.number())');
    expect(verify(code)).toEqual([]);
    expect(verify(code, {}, true)).toEqual([]);
  });

  it('reports mismatches at the source declaration', () => {
    expect(verify(object('name: v.string(), age: v.string()'))).toEqual([
      {
        level: 'error',
        code: 'TYPE_MISMATCH',
        message: 'The generated schema does not match the type "Person".',
        symbol: 'Person',
        line: 7,
        column: 3,
      },
    ]);
  });

  it('checks defaults and narrowed schemas in the directions that make sense', () => {
    const withDefault = object('name: v.optional(v.string(), "a"), age: v.optional(v.number())');
    expect(verify(withDefault, { hasDefault: true })).toEqual([]);
    const wrongDefault = object('name: v.optional(v.number(), 1), age: v.optional(v.number())');
    expect(verify(wrongDefault, { hasDefault: true })).toHaveLength(1);

    const narrowed = object('name: v.literal("a"), age: v.optional(v.number())');
    expect(verify(narrowed)).toHaveLength(1);
    expect(verify(narrowed, { isNarrowed: true })).toEqual([]);
  });

  it('skips schemas that cannot be verified', () => {
    const wrong = object('name: v.number()');
    expect(verify(wrong, { hasUnverifiableType: true })).toEqual([]);
    expect(verify(wrong, { exported: false })).toEqual([]);
  });

  it('reports schemas that do not compile once, without a type mismatch', () => {
    const missing = verify(object('name: v.nothing()'));
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ code: 'INVALID_SCHEMA_TS2339', symbol: 'Person', line: 7 });

    const syntax = verify('export const personSchema = v.object({;');
    expect(syntax[0]!.code).toMatch(/^INVALID_SCHEMA_TS1/);
  });
});
