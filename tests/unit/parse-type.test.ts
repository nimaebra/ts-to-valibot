import { describe, expect, it } from 'vitest';
import { generate } from '../../src/core/generate';
import { defaultGetSchemaName } from '../../src/core/naming';

describe('defaultGetSchemaName', () => {
  it('converts identifiers to camelCase + Schema', () => {
    expect(defaultGetSchemaName('User')).toBe('userSchema');
    expect(defaultGetSchemaName('HTTPRequest')).toBe('httpRequestSchema');
    expect(defaultGetSchemaName('ID')).toBe('idSchema');
    expect(defaultGetSchemaName('user_profile')).toBe('userProfileSchema');
  });
});

describe('parse-type & codegen coverage', () => {
  it('handles primitives, literals, objects, arrays, tuples, unions, intersections, and utilities', () => {
    const sourceText = `
      export enum Role {
        Admin = 'admin',
        User = 'user',
      }

      export const enum Flag {
        On = 1,
        Off = 0,
      }

      export interface Base {
        id: string;
      }

      export interface User extends Base {
        name: string;
        bio?: string;
        nickname: string | undefined;
        deletedAt: string | null;
        tags: readonly string[];
        coords: [number, number];
        restTuple: [string, ...number[]];
        optTuple: [string, number?];
        role: Role;
        flag: Flag;
        scores: Record<'math' | 'science', number>;
        meta: Record<string, unknown>;
        mixed: { fixed: string; [k: string]: string | number };
      }

      export type UserPatch = Partial<User>;
      export type UserName = Pick<User, 'name'>;
      export type UserWithoutId = Omit<User, 'id'>;
      export type Status = 'idle' | 'loading' | 'done';
      export type NonNullStr = NonNullable<string | null | undefined>;
      export type OnlyStrings = Extract<string | number | boolean, string>;
    `;

    const res = generate({ sourceText, skipValidation: true });
    const out = res.getValibotSchemasFile('./models');

    expect(res.errors).toEqual([]);
    expect(out).toContain('v.enum(Role)');
    expect(out).toContain('v.picklist([1, 0])');
    expect(out).toContain('...baseSchema.entries,');
    expect(out).toContain('bio: v.optional(v.string()),');
    expect(out).toContain('nickname: v.undefinedable(v.string()),');
    expect(out).toContain('deletedAt: v.nullable(v.string()),');
    expect(out).toContain('tags: v.pipe(v.array(v.string()), v.readonly()),');
    expect(out).toContain('coords: v.tuple([v.number(), v.number()]),');
    expect(out).toContain('restTuple: v.tupleWithRest([v.string()], v.number()),');
    expect(out).toContain('optTuple: v.tuple([v.string(), v.optional(v.number())]),');
    expect(out).toContain('scores: v.object({');
    expect(out).toContain('meta: v.record(v.string(), v.unknown()),');
    expect(out).toContain('v.objectWithRest(');
    expect(out).toContain('export const userPatchSchema = v.partial(userSchema);');
    expect(out).toContain("export const userNameSchema = v.pick(userSchema, ['name']);");
    expect(out).toContain("export const userWithoutIdSchema = v.omit(userSchema, ['id']);");
    expect(out).toContain("export const statusSchema = v.picklist(['idle', 'loading', 'done']);");
    expect(out).toContain('export const nonNullStrSchema = v.string();');
    expect(out).toContain('export const onlyStringsSchema = v.string();');
  });

  it('respects exactOptionalPropertyTypes matrix', () => {
    const sourceText = `
      export interface StrictModel {
        a?: string;
        b?: string | undefined;
        c: string | undefined;
        d: string | null;
        e?: string | null;
        f: string | null | undefined;
      }
    `;

    const res = generate({
      sourceText,
      exactOptionalPropertyTypes: true,
      skipValidation: true,
    });
    const out = res.getValibotSchemasFile('./strict');

    expect(out).toContain('a: v.exactOptional(v.string()),');
    expect(out).toContain('b: v.optional(v.string()),');
    expect(out).toContain('c: v.undefinedable(v.string()),');
    expect(out).toContain('d: v.nullable(v.string()),');
    expect(out).toContain('e: v.exactOptional(v.nullable(v.string())),');
    expect(out).toContain('f: v.undefinedable(v.nullable(v.string())),');
  });

  it('emits warnings on unsupported constructs and errors when unsupportedFallback is error', () => {
    const sourceText = `
      export type Dynamic<T> = T extends string ? number : boolean;
      export type Mapped = { [K in 'a' | 'b']: number };
    `;

    const warnRes = generate({ sourceText, skipValidation: true });
    expect(warnRes.warnings.length).toBeGreaterThan(0);
    expect(warnRes.errors).toEqual([]);

    const errRes = generate({
      sourceText,
      unsupportedFallback: 'error',
      skipValidation: true,
    });
    expect(errRes.errors.length).toBeGreaterThan(0);
  });
});
