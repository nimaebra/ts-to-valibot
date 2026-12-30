import { describe, expect, it } from 'vitest';
import { generate } from '../../src/core/generate';
import { verifyTypesInMemory } from '../../src/core/validator/verify-types';

describe('type-equivalence verification', () => {
  it('passes with zero errors on rich TypeScript models (standard mode)', () => {
    const sourceText = `
      export enum Role {
        Admin = 'admin',
        User = 'user',
      }

      export const enum Level {
        Low = 1,
        High = 2,
      }

      export interface BaseEntity {
        id: string;
        createdAt: Date;
      }

      export interface User extends BaseEntity {
        name: string;
        bio?: string;
        nickname: string | undefined;
        deletedAt: string | null;
        role: Role;
        level: Level;
        tags: readonly string[];
        pair: [string, number];
        rest: [string, ...number[]];
        optTuple: [string, number?];
        scores: Record<'a' | 'b', number>;
        extra: Record<string, unknown>;
      }

      export type UserPatch = Partial<User>;
      export type UserSummary = Pick<User, 'id' | 'name'>;
      export type UserCreate = Omit<User, 'id' | 'createdAt'>;

      export type Event =
        | { type: 'created'; id: string }
        | { type: 'deleted'; id: string; reason: string };

      export interface TreeNode {
        id: string;
        parent: TreeNode | null;
        children: TreeNode[];
      }

      export type MutualA = { b?: MutualB; name: string };
      export type MutualB = { a?: MutualA; count: number };
    `;

    const res = generate({
      sourceText,
      importStyle: 'namespace',
      skipValidation: false,
    });
    expect(res.errors).toEqual([]);
  });

  it('passes with zero errors under exactOptionalPropertyTypes: true', () => {
    const sourceText = `
      export interface ExactModel {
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
      skipValidation: false,
    });
    expect(res.errors).toEqual([]);
  });

  it('passes with named importStyle as well', () => {
    const sourceText = `
      export enum Color {
        Red = 'red',
        Blue = 'blue',
      }
      export interface Item {
        id: string;
        color: Color;
        empty: null;
        children: Item[];
      }
    `;

    const res = generate({
      sourceText,
      importStyle: 'named',
      skipValidation: false,
    });
    expect(res.errors).toEqual([]);
  });

  it('detects intentionally mismatched schemas', () => {
    const sourceText = `
      export interface Person {
        name: string;
        age: number;
      }
    `;
    const brokenSchemaCode = `
      import * as v from 'valibot';
      export const personSchema = v.object({
        name: v.string(),
        age: v.string(), // intentional mismatch!
      });
    `;

    const errors = verifyTypesInMemory({
      sourceText,
      schemaCode: brokenSchemaCode,
      schemas: [
        {
          sourceName: 'Person',
          schemaName: 'personSchema',
          exported: true,
          isRecursive: false,
          kind: 'interface',
        },
      ],
      validationMode: 'assignable',
    });

    expect(errors.length).toBeGreaterThan(0);
  });
});
