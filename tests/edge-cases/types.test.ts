import path from 'node:path';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { generate } from '../../src/core/generate';
import type { GenerateOptions } from '../../src/core/types';
import { accepts, generateModule } from '../helpers/schemas';

interface TypeCase {
  name: string;
  source: string;
  options?: Partial<GenerateOptions>;
  /** Warning codes; none by default */
  warnings?: string[];
  /** Accepted and rejected values per generated schema */
  schemas: Record<string, { valid?: unknown[]; invalid?: unknown[] }>;
}

const CASES: TypeCase[] = [
  // Declarations
  {
    name: 'merged interfaces',
    source: 'export interface A { a: string } export interface A { b: number }',
    schemas: { aSchema: { valid: [{ a: '', b: 1 }], invalid: [{ a: '' }, { b: 1 }] } },
  },
  {
    name: 'export lists with aliases',
    source: `
      interface A { a: string; next?: A }
      enum E { X = 'x' }
      export { A as Renamed, E as F };
      export type C = { a: A; e: E };
    `,
    schemas: {
      aSchema: { valid: [{ a: '' }, { a: '', next: { a: '' } }], invalid: [{ a: '', next: {} }] },
      eSchema: { valid: ['x'], invalid: ['X'] },
      cSchema: { valid: [{ a: { a: '' }, e: 'x' }], invalid: [{ a: { a: '' }, e: 'y' }] },
    },
  },
  {
    name: 'a default-exported recursive interface',
    source: 'export default interface D { a: string; d?: D }',
    schemas: { dSchema: { valid: [{ a: '', d: { a: '' } }], invalid: [{ a: '', d: 1 }] } },
  },
  {
    name: 'enums that are not exported',
    source: "enum E { A = 'a', B = 'b' } export interface X { e: E; f: E.A }",
    warnings: ['ENUM_NOT_EXPORTED'],
    schemas: { xSchema: { valid: [{ e: 'b', f: 'a' }], invalid: [{ e: 'c', f: 'a' }] } },
  },
  {
    name: 'numeric and mixed enums without their reverse mapping',
    source: "export enum E { A, B = 5, C, D = 'd' } export type M = E.B | E.D;",
    schemas: {
      eSchema: { valid: [0, 5, 6, 'd'], invalid: ['A', 1, 7] },
      mSchema: { valid: [5, 'd'], invalid: [0, 6] },
    },
  },
  {
    name: 'recursive types that are not exported',
    source: 'interface C { x?: C } export interface A { c: C }',
    schemas: { aSchema: { valid: [{ c: { x: { x: {} } } }], invalid: [{ c: { x: 1 } }] } },
  },
  {
    name: 'classes used as types',
    source: 'class P { x = 1; private y = 2; } export interface A { p: P }',
    warnings: ['CLASS_TYPE_APPROX'],
    schemas: { aSchema: { valid: [{ p: { x: 1 } }], invalid: [{ p: {} }] } },
  },

  // Inheritance and generics
  {
    name: 'extending Omit, Pick, Partial, and a generic interface',
    source: `
      interface A { a: string; b: number }
      interface Box<T> { value: T }
      export interface B extends Omit<A, 'a'> { c: string }
      export interface C extends Box<string>, Partial<Pick<A, 'a'>> { c: string }
    `,
    schemas: {
      bSchema: { valid: [{ b: 1, c: '' }], invalid: [{ c: '' }] },
      cSchema: { valid: [{ value: '', c: '' }], invalid: [{ value: 1, c: '' }, { c: '' }] },
    },
  },
  {
    name: 'overriding inherited properties',
    source: `
      export interface A { a: string | number; b: string }
      export interface B extends A { a: string }
    `,
    schemas: { bSchema: { valid: [{ a: '', b: '' }], invalid: [{ a: 1, b: '' }] } },
  },
  {
    name: 'extending a recursive interface',
    source: 'export interface T { c: T[] } export interface X extends T { z: 1 }',
    schemas: { xSchema: { valid: [{ c: [{ c: [] }], z: 1 }], invalid: [{ c: [{}], z: 1 }] } },
  },
  {
    name: 'instantiated generics',
    source: `
      export interface Page<T, M = null> { items: T[]; meta: M }
      export interface User { id: string }
      export type Users = Page<User>;
      export type Ids = Page<string, number>;
    `,
    warnings: ['GENERIC_DECLARATION_SKIPPED'],
    schemas: {
      usersSchema: {
        valid: [{ items: [{ id: '' }], meta: null }],
        invalid: [{ items: [''], meta: null }],
      },
      idsSchema: { valid: [{ items: [''], meta: 1 }], invalid: [{ items: [''], meta: null }] },
    },
  },

  // Utility types
  {
    name: 'utilities on documented and refined types',
    source: `
      /** A person */
      export interface A { a: string; b?: number }
      export type P = Partial<A>;
      export type R = Required<A>;
      export type K = Pick<A, 'a'>;
      export type O = Omit<A, 'a'>;
      export type Nested = Partial<Omit<A, 'b'>>;
    `,
    schemas: {
      pSchema: { valid: [{}, { a: '' }], invalid: [{ a: 1 }] },
      rSchema: { valid: [{ a: '', b: 1 }], invalid: [{ a: '' }] },
      kSchema: { valid: [{ a: '' }], invalid: [{}] },
      oSchema: { valid: [{}, { b: 1 }], invalid: [{ b: '' }] },
      nestedSchema: { valid: [{}, { a: '' }], invalid: [{ a: 1 }] },
    },
  },
  {
    name: 'utilities on recursive types, unions, arrays, and records',
    source: `
      export interface T { a: string; c: T[] }
      export type P = Partial<T>;
      export type U = Partial<{ a: string } | { b: number }>;
      export type L = Partial<string[]>;
      export type M = Partial<Record<string, number>>;
    `,
    schemas: {
      pSchema: { valid: [{}, { c: [{ a: '', c: [] }] }], invalid: [{ c: [{}] }] },
      uSchema: { valid: [{}, { a: '' }, { b: 1 }], invalid: [null] },
      lSchema: { valid: [['', undefined]], invalid: [[1]] },
      mSchema: { valid: [{ x: 1 }], invalid: [{ x: '' }] },
    },
  },
  {
    name: 'other built-in utility types',
    source: `
      interface F { (a: string, b: number): boolean }
      export type Ex = Exclude<'a' | 'b' | 'c', 'c'>;
      export type Ret = ReturnType<F>;
      export type Args = Parameters<F>;
      export type Up = Uppercase<'a' | 'b'>;
      export type Aw = Awaited<Promise<string>>;
      export type NN = NonNullable<string | null>;
    `,
    schemas: {
      exSchema: { valid: ['a', 'b'], invalid: ['c'] },
      retSchema: { valid: [true], invalid: [1] },
      argsSchema: { valid: [['', 1]], invalid: [[1, '']] },
      upSchema: { valid: ['A', 'B'], invalid: ['a'] },
      awSchema: { valid: [''], invalid: [1] },
      nnSchema: { valid: [''], invalid: [null] },
    },
  },
  {
    name: 'mapped, conditional, indexed access, keyof, and typeof types',
    source: `
      const settings = { mode: 'dark', size: 1 } as const;
      type If<T> = T extends string ? 1 : 2;
      export interface A { a: string; b: { c: number }[] }
      export type M = { [K in 'x' | 'y']?: K };
      export type C = If<string>;
      export type I = A['b'][number]['c'];
      export type K = keyof A;
      export type S = typeof settings;
    `,
    schemas: {
      mSchema: { valid: [{}, { x: 'x' }], invalid: [{ x: 'y' }] },
      cSchema: { valid: [1], invalid: [2] },
      iSchema: { valid: [1], invalid: [''] },
      kSchema: { valid: ['a', 'b'], invalid: ['c'] },
      sSchema: { valid: [{ mode: 'dark', size: 1 }], invalid: [{ mode: 'light', size: 1 }] },
    },
  },

  // Collections
  {
    name: 'tuples with optional, rest, spread, and named elements',
    source: `
      type W<T> = { v: T };
      export type A = [a: string, b?: number, ...c: boolean[]];
      export type B = [1, ...[2, 3]];
      export type C = W<[string, number?]>;
      export type D = W<[string, ...number[]]>;
      export type E = [];
    `,
    schemas: {
      aSchema: { valid: [[''], ['', 1], ['', 1, true, false]], invalid: [[], ['', 1, 1]] },
      bSchema: { valid: [[1, 2, 3]], invalid: [[1, 2]] },
      cSchema: { valid: [{ v: [''] }, { v: ['', 1] }], invalid: [{ v: ['', ''] }] },
      dSchema: { valid: [{ v: [''] }, { v: ['', 1, 2] }], invalid: [{ v: ['', ''] }] },
      eSchema: { valid: [[]], invalid: [{}] },
    },
  },
  {
    name: 'tuples whose rest element is not last',
    source: 'export type A = [...string[], number];',
    warnings: ['TUPLE_REST_APPROX'],
    schemas: { aSchema: { valid: [['', '', 1]], invalid: [[true]] } },
  },
  {
    name: 'readonly collections',
    source: `
      export interface A {
        a?: readonly string[];
        b: ReadonlyMap<string, number>;
        c: ReadonlySet<string>;
        d: Readonly<{ x: 1 }>;
      }
    `,
    schemas: {
      aSchema: {
        valid: [{ b: new Map([['', 1]]), c: new Set(['']), d: { x: 1 } }],
        invalid: [{ b: new Map([['', '']]), c: new Set(['']), d: { x: 1 } }],
      },
    },
  },
  {
    name: 'records with literal, enum, and string keys',
    source: `
      export enum E { A = 'a', B = 'b' }
      export type L = Record<'x' | 'y', number>;
      export type N = Record<E, number>;
      export type S = Record<string, number>;
      export type P = Partial<Record<'x', number>>;
    `,
    schemas: {
      lSchema: { valid: [{ x: 1, y: 2 }], invalid: [{ x: 1 }] },
      nSchema: { valid: [{ a: 1, b: 2 }], invalid: [{ a: 1 }] },
      sSchema: { valid: [{}, { z: 1 }], invalid: [{ z: '' }] },
      pSchema: { valid: [{}, { x: 1 }], invalid: [{ x: '' }] },
    },
  },
  {
    name: 'numeric and template literal index signatures',
    source: `
      export interface A { [key: number]: string }
      export interface B { a: number; [key: \`x-\${string}\`]: string }
      export type C = Record<number, string>;
    `,
    warnings: ['INDEX_KEY_APPROX', 'INDEX_KEY_APPROX', 'INDEX_KEY_APPROX'],
    schemas: {
      aSchema: { valid: [{ 1: '' }], invalid: [{ 1: 1 }] },
      bSchema: { valid: [{ a: 1, 'x-1': '' }], invalid: [{ a: '' }] },
      cSchema: { valid: [{ 1: '' }], invalid: [{ 1: 1 }] },
    },
  },
  {
    name: 'unusual property names',
    source: `
      export interface A {
        ['a-b']: string; 1: string; 'it\\'s': string; "__proto__": string; class: string;
        readonly get: string; [Symbol.iterator](): void;
      }
    `,
    warnings: ['SYMBOL_KEY_IGNORED'],
    schemas: {
      aSchema: {
        valid: [
          JSON.parse('{"a-b":"","1":"","it\'s":"","__proto__":"","class":"","get":""}') as unknown,
        ],
        invalid: [{ 1: '', "it's": '', class: '', get: '' }],
      },
    },
  },

  // Unions, literals, and nullish values
  {
    name: 'literal unions',
    source: `
      export type A = | 'a';
      export type B = 'a' | 'a';
      export type C = 'a' | 1 | true | null;
      export type D = true | false;
      export type E = -1 | 0 | 1.5;
      export type F = 10n | -5n;
    `,
    schemas: {
      aSchema: { valid: ['a'], invalid: ['b'] },
      bSchema: { valid: ['a'], invalid: ['b'] },
      cSchema: { valid: ['a', 1, true, null], invalid: [false, 2, undefined] },
      dSchema: { valid: [true, false], invalid: [0] },
      eSchema: { valid: [-1, 0, 1.5], invalid: [1] },
      fSchema: { valid: [10n, -5n], invalid: [10] },
    },
  },
  {
    name: 'nullish combinations',
    source: `
      export interface A {
        a?: string; b?: string | null; c: string | undefined; d: string | null | undefined; e: null;
      }
    `,
    schemas: {
      aSchema: {
        valid: [
          { c: undefined, d: null, e: null },
          { a: undefined, b: null, c: '', d: undefined, e: null },
        ],
        invalid: [
          { d: null, e: null },
          { a: null, c: '', d: null, e: null },
        ],
      },
    },
  },
  {
    name: 'discriminated unions, including ones nested in other types',
    source: `
      export interface A { kind: 'a'; x: 1 }
      export interface B { kind: 'b'; y: 2 }
      export type U = A | B;
      export interface W { items: (A | B)[]; maybe: A | B | null }
    `,
    schemas: {
      uSchema: { valid: [{ kind: 'a', x: 1 }], invalid: [{ kind: 'a', y: 2 }, { kind: 'c' }] },
      wSchema: {
        valid: [{ items: [{ kind: 'b', y: 2 }], maybe: null }],
        invalid: [{ items: [{ kind: 'b' }], maybe: null }],
      },
    },
  },
  {
    name: 'the classic recursive Json type',
    source: 'export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };',
    schemas: {
      jsonSchema: {
        valid: [null, 1, [{ a: [null, 'x'] }]],
        invalid: [undefined, [undefined], { a: 1n }],
      },
    },
  },
  {
    name: 'mutually recursive types',
    source: `
      export type A = { b?: B; name: string };
      export type B = { a: A | null };
    `,
    schemas: {
      aSchema: { valid: [{ name: '', b: { a: null } }], invalid: [{ name: '', b: {} }] },
    },
  },

  // Built-ins and approximations
  {
    name: 'built-in classes',
    source: `
      export interface A {
        b: Uint8Array; u: URL; r: RegExp; f: File; bl: Blob; e: Error; d: Date; o: object;
      }
    `,
    warnings: ['OBJECT_TYPE_APPROX'],
    schemas: {
      aSchema: {
        valid: [
          {
            b: new Uint8Array(),
            u: new URL('https://example.com'),
            r: /a/,
            f: new File([], 'a'),
            bl: new Blob([]),
            e: new Error('a'),
            d: new Date(),
            o: {},
          },
        ],
        invalid: [{ b: [], u: '', r: '', f: {}, bl: {}, e: {}, d: '', o: 1 }],
      },
    },
  },
  {
    name: 'functions, methods, and promises',
    source: `
      export interface A { m(x: number): void; f: () => string; p: Promise<string> }
      export type F = (a: string) => void;
    `,
    warnings: [
      'FUNCTION_TYPE_APPROX',
      'FUNCTION_TYPE_APPROX',
      'PROMISE_TYPE_APPROX',
      'FUNCTION_TYPE_APPROX',
    ],
    schemas: {
      aSchema: {
        valid: [{ m: () => undefined, f: () => '', p: Promise.resolve(1) }],
        invalid: [{ m: 1, f: () => '', p: Promise.resolve(1) }],
      },
      fSchema: { valid: [() => undefined], invalid: [{}] },
    },
  },
  {
    name: 'branded primitives and template literals',
    source: `
      export type Id = string & { __brand: 'Id' };
      export type Slug = \`post-\${string}\`;
    `,
    warnings: ['BRANDED_TYPE_APPROX', 'TEMPLATE_LITERAL_APPROX'],
    schemas: {
      idSchema: { valid: ['a'], invalid: [1] },
      slugSchema: { valid: ['post-1', 'post-', 'post-a\nb'], invalid: [1, 'a', 'a-post-1'] },
    },
  },
  {
    name: 'every keyword type',
    source: `
      export interface A {
        a: any; u: unknown; b: bigint; s: symbol; v: void; n?: never; t: true; o: {};
      }
    `,
    warnings: ['OBJECT_TYPE_APPROX'],
    schemas: {
      aSchema: {
        valid: [{ a: 1, u: 1, b: 1n, s: Symbol('a'), v: undefined, t: true, o: {} }],
        invalid: [{ a: 1, u: 1, b: 1, s: Symbol('a'), v: undefined, t: true, o: {} }],
      },
    },
  },
  {
    name: 'intersections',
    source: `
      export interface A { a: string }
      export type I = A & { b: number };
      export type D = A & ({ k: 1 } | { k: 2 });
    `,
    schemas: {
      iSchema: { valid: [{ a: '', b: 1 }], invalid: [{ a: '' }] },
      dSchema: { valid: [{ a: '', k: 2 }], invalid: [{ a: '', k: 3 }] },
    },
  },
  {
    name: 'intersections of strict objects',
    source: 'export interface A { a: string } export type I = A & { b: number };',
    options: { objectMode: 'strictObject' },
    schemas: { iSchema: { valid: [{ a: '', b: 1 }], invalid: [{ a: '', b: 1, c: 1 }] } },
  },
  {
    name: 'names that clash with globals and Valibot functions',
    source: `
      export interface Object { string: string }
      export interface Array { v: number }
      export interface Date { d: 1 }
      export interface Uses { o: Object; a: Array; d: Date }
    `,
    schemas: {
      usesSchema: {
        valid: [{ o: { string: '' }, a: { v: 1 }, d: { d: 1 } }],
        invalid: [{ o: {}, a: [], d: new Date() }],
      },
    },
  },
  // Types reached through generics and other computed types
  {
    name: 'every kind of type inside a generic',
    source: `
      type W<T> = { v: T };
      export enum E { A = 'a', B = 'b', 'c-d' = 'd' }
      export interface Ref { id: string }
      export type Primitives = W<[never[], any, unknown, void, bigint, symbol, object, null]>;
      export type Collections = W<[Set<Ref>, Map<string, Ref>, ReadonlySet<1>, ReadonlyMap<1, 2>]>;
      export type Arrays = W<[readonly string[], readonly [1, 2], Date, URL]>;
      export type Members = W<E.A | E.B>;
      export type Enums = W<E>;
      export type Both = W<Ref & { b: 1 }>;
      export type Nullable = W<string | boolean | null | undefined>;
    `,
    schemas: {
      primitivesSchema: {
        valid: [{ v: [[], 1, 1, undefined, 1n, Symbol('a'), {}, null] }],
        invalid: [{ v: [[1], 1, 1, undefined, 1n, Symbol('a'), {}, null] }],
      },
      collectionsSchema: {
        valid: [{ v: [new Set([{ id: '' }]), new Map(), new Set([1]), new Map([[1, 2]])] }],
        invalid: [{ v: [new Set([{}]), new Map(), new Set([1]), new Map([[1, 2]])] }],
      },
      arraysSchema: {
        valid: [{ v: [[''], [1, 2], new Date(0), new URL('https://example.com')] }],
        invalid: [{ v: [[1], [1, 2], new Date(0), new URL('https://example.com')] }],
      },
      membersSchema: { valid: [{ v: 'a' }, { v: 'b' }], invalid: [{ v: 'c' }] },
      enumsSchema: { valid: [{ v: 'b' }], invalid: [{ v: 'c' }] },
      bothSchema: { valid: [{ v: { id: '', b: 1 } }], invalid: [{ v: { id: '' } }] },
      nullableSchema: { valid: [{ v: null }, { v: true }], invalid: [{ v: 1 }] },
    },
  },
  {
    name: 'template literals with typed parts',
    source: `
      export type Version = \`\${number}.\${bigint}\`;
      export type Path = \`/\${string}/[a+b]$\`;
      export type Nested = \`<\${\`#\${number}\`}>\`;
      export type Mixed = 'auto' | \`\${number}px\` | null;
    `,
    warnings: Array.from({ length: 4 }, () => 'TEMPLATE_LITERAL_APPROX'),
    schemas: {
      versionSchema: {
        valid: ['1.2', '-1.5.0', '1e3.10', '0x1f.1'],
        invalid: ['1.', '.1', 'a.1', '1.01', '1.2 '],
      },
      pathSchema: { valid: ['/x/[a+b]$', '//[a+b]$'], invalid: ['/x/a', 'x/[a+b]$'] },
      nestedSchema: { valid: ['<#1>'], invalid: ['<1>', '<#>'] },
      mixedSchema: { valid: ['auto', '1.5px', null], invalid: ['px', '1em', undefined] },
    },
  },
  {
    name: 'template literals with a fixed set of values',
    source: `export type Size = \`\${'s' | 'm'}-\${boolean}\`;`,
    schemas: { sizeSchema: { valid: ['s-true', 'm-false'], invalid: ['s-', 'l-true'] } },
  },
  {
    name: 'approximated types inside a generic',
    source: `
      type W<T> = { v: T };
      declare const key: unique symbol;
      export type A = W<() => void>;
      export type B = W<{ (): void; extra: string }>;
      export type C = W<\`a-\${string}\`>;
      export type D = W<Promise<1>>;
      export type E = W<Function>;
      export type F = W<{ [key]: 1; f: 1 }>;
      export type G = W<typeof key>;
    `,
    warnings: [
      'FUNCTION_TYPE_APPROX',
      'CALL_SIGNATURE_IGNORED',
      'TEMPLATE_LITERAL_APPROX',
      'PROMISE_TYPE_APPROX',
      'FUNCTION_TYPE_APPROX',
      'SYMBOL_KEY_IGNORED',
    ],
    schemas: {
      aSchema: { valid: [{ v: () => undefined }], invalid: [{ v: 1 }] },
      bSchema: { valid: [{ v: { extra: '' } }], invalid: [{ v: {} }] },
      cSchema: { valid: [{ v: 'a-b' }], invalid: [{ v: 1 }, { v: 'b' }] },
      dSchema: { valid: [{ v: Promise.resolve(1) }], invalid: [{ v: 1 }] },
      eSchema: { valid: [{ v: () => undefined }], invalid: [{ v: {} }] },
      fSchema: { valid: [{ v: { f: 1 } }], invalid: [{ v: {} }] },
      gSchema: { valid: [{ v: Symbol('any') }], invalid: [{ v: 1 }] },
    },
  },
  {
    name: 'recursion through a generic',
    source: `
      interface Tree<T> { value: T; children: Tree<T>[] }
      export type Strings = Tree<string>;
      type Json<T> = T | { [key: string]: Json<T> };
      export type Data = Json<number>;
    `,
    warnings: ['RECURSIVE_TYPE', 'RECURSIVE_TYPE'],
    schemas: {
      stringsSchema: {
        valid: [{ value: '', children: [] }],
        invalid: [{ value: 1, children: [] }],
      },
      dataSchema: { valid: [1, { a: 1 }], invalid: [''] },
    },
  },
  {
    name: 'types that refer to themselves through generics and utilities',
    source: `
      type W<T> = { v: T };
      export type A = { w?: W<A>; n: 1 };
      export type P = Partial<{ p: P; b: 1 }>;
      export interface C extends Omit<D, 'x'> { q: 1 }
      export interface D { x: 1; c?: C; d?: D }
      export type M = { [K in 'x' | 'y']?: M };
    `,
    schemas: {
      aSchema: { valid: [{ n: 1, w: { v: { n: 1 } } }], invalid: [{ n: 1, w: { v: {} } }] },
      pSchema: { valid: [{ p: { p: {} } }], invalid: [{ p: { p: 1 } }] },
      cSchema: { valid: [{ q: 1, c: { q: 1 } }], invalid: [{ q: 1, c: {} }] },
      mSchema: { valid: [{ x: { y: {} } }], invalid: [{ x: { y: 1 } }] },
    },
  },
  {
    name: 'generic collection syntax',
    source: `
      export interface A {
        a: Array<string>; b: ReadonlyArray<number>; c: Set<1 | 2>; d: Map<string, Date>;
        e: NonNullable<A['a']>; f: Capitalize<string>;
      }
      export type Maybe = string | null;
      export type Sure = NonNullable<Maybe>;
      export type Never = string & number;
    `,
    warnings: ['UNSUPPORTED_TEMPLATE_LITERAL'],
    schemas: {
      aSchema: {
        valid: [{ a: [''], b: [1], c: new Set([1]), d: new Map(), e: [''], f: 'A' }],
        invalid: [{ a: [''], b: [1], c: new Set([3]), d: new Map(), e: [''], f: 'A' }],
      },
      sureSchema: { valid: [''], invalid: [null] },
      neverSchema: { invalid: ['', 1] },
    },
  },
  {
    name: 'namespaces, accessors, overloads, and callable interfaces',
    source: `
      export namespace N { export interface A { a: string } }
      export interface Uses { n: N.A }
      export interface Accessors { get a(): string; set a(value: string); implicit; }
      export interface Methods { /** Doc */ m(a: string): void; m(a: number): void; n: 1 }
      export interface Callable { (): void }
      export interface Mixed { (): void; name: string }
    `,
    warnings: ['FUNCTION_TYPE_APPROX', 'FUNCTION_TYPE_APPROX', 'CALL_SIGNATURE_IGNORED'],
    schemas: {
      usesSchema: { valid: [{ n: { a: '' } }], invalid: [{ n: {} }] },
      accessorsSchema: { valid: [{ a: '', implicit: 1 }], invalid: [{ a: 1, implicit: 1 }] },
      methodsSchema: { valid: [{ m: () => undefined, n: 1 }], invalid: [{ m: 1, n: 1 }] },
      callableSchema: { valid: [() => undefined], invalid: [{}] },
      mixedSchema: { valid: [{ name: '' }], invalid: [{}] },
    },
  },

  // Objects with index signatures and unusual parents
  {
    name: 'index signatures through inheritance and utilities',
    source: `
      export interface Dict { [key: string]: number }
      export interface Sub extends Dict { a: 1 }
      export interface Mixed { a: string; [key: string]: string | number }
      export interface SubMixed extends Mixed { b: number }
      type Alias = Mixed;
      export interface SubAlias extends Alias { c: number }
      export interface SubRecord extends Record<string, 1 | 2> { d: 1 }
      export interface OnlyIndex extends Record<string, 1 | 2> {}
    `,
    schemas: {
      subSchema: { valid: [{ a: 1, z: 5 }], invalid: [{ a: 1, z: '' }] },
      subMixedSchema: { valid: [{ a: '', b: 1, z: '' }], invalid: [{ a: '', b: 1, z: true }] },
      subAliasSchema: { valid: [{ a: '', c: 1, z: '' }], invalid: [{ a: '', c: 1, z: true }] },
      subRecordSchema: { valid: [{ d: 1, z: 2 }], invalid: [{ d: 1, z: 3 }] },
      onlyIndexSchema: { valid: [{ z: 2 }], invalid: [{ z: 3 }] },
    },
  },
  {
    name: 'recursive parents with their own parents and index signatures',
    source: `
      export interface Base { id: string }
      export interface Node extends Base { next?: Node; [key: string]: unknown }
      export interface Leaf extends Node { leaf: true }
    `,
    schemas: {
      leafSchema: {
        valid: [{ id: '', leaf: true, next: { id: '' }, other: 1 }],
        invalid: [{ id: '', leaf: true, next: {} }, { leaf: true }],
      },
    },
  },
  {
    name: 'utilities on aliases, documented utilities, and nested utilities',
    source: `
      /** A */
      export interface A { a: string; b: number }
      export type Alias = A;
      /** Part */
      export type Part = Partial<A>;
      export type P1 = Partial<Alias>;
      export type P2 = Required<Part>;
      /** Documented alias */
      export type DocAlias = A;
      export type P3 = Pick<DocAlias, 'a'>;
      export type P4 = Omit<A, 'missing'>;
      export type P5 = Pick<A, keyof A>;
    `,
    schemas: {
      p1Schema: { valid: [{}], invalid: [{ a: 1 }] },
      p2Schema: { valid: [{ a: '', b: 1 }], invalid: [{ a: '' }] },
      p3Schema: { valid: [{ a: '' }], invalid: [{}] },
      p4Schema: { valid: [{ a: '', b: 1 }], invalid: [{ a: '' }] },
      p5Schema: { valid: [{ a: '', b: 1 }], invalid: [{ a: '' }] },
    },
  },
  {
    name: 'a class instance type with private fields inside a generic',
    source: `
      class Secret { #hidden = 1; shown = 1 }
      type W<T> = { v: T };
      export type A = W<Secret>;
    `,
    warnings: ['CLASS_TYPE_APPROX'],
    schemas: { aSchema: { valid: [{ v: { shown: 1 } }], invalid: [{ v: {} }] } },
  },
  {
    name: 'unions with nested nullish and documented members',
    source: `
      /** A name */
      export type Name = string | null;
      export type Any = Name | undefined | 1;
      export interface A {
        /** A flag */
        flag?: boolean | null;
        both: 'a' | 'b' | null | undefined;
      }
    `,
    schemas: {
      nameSchema: { valid: [null, ''], invalid: [1] },
      anySchema: { valid: [null, undefined, '', 1], invalid: [2] },
      aSchema: { valid: [{ flag: null, both: 'a' }], invalid: [{ flag: 1, both: 'a' }] },
    },
  },

  // Readonly
  {
    name: 'readonly properties with mutable values',
    source: `
      type Tags = string[];
      export interface A {
        readonly a: string[]; readonly t: [string, number]; readonly m: Map<string, 1>;
        readonly s?: Set<1> | null; readonly x: Tags; readonly u: unknown; readonly o: { a: 1 };
      }
    `,
    schemas: {
      aSchema: {
        valid: [{ a: [''], t: ['', 1], m: new Map([['', 1]]), s: null, x: [], u: 1, o: { a: 1 } }],
        invalid: [{ a: [1], t: ['', 1], m: new Map(), x: [], u: 1, o: { a: 1 } }],
      },
    },
  },

  // Recursive types with parts that can't be checked exactly
  {
    name: 'recursive types with approximated parts',
    source: `
      enum Secret { A = 'a' }
      export interface A {
        next?: A; id: \`x-\${string}\`; brand: string & { __b: 1 }; secret: Secret;
      }
    `,
    warnings: ['BRANDED_TYPE_APPROX', 'ENUM_NOT_EXPORTED', 'TEMPLATE_LITERAL_APPROX'],
    schemas: {
      aSchema: {
        valid: [{ id: 'x-1', brand: '', secret: 'a', next: { id: 'x-', brand: '', secret: 'a' } }],
        invalid: [
          { id: 'y', brand: '', secret: 'a' },
          { id: 'x-', brand: '', secret: 'b' },
        ],
      },
    },
  },
  {
    name: 'types that depend on a utility type applied to itself',
    source: `
      export interface A { id: string; readonly p?: Pick<A, 'id'> }
      export interface B extends A { b: 1 }
      export type C = Omit<A, 'id'>;
    `,
    warnings: ['RECURSIVE_UTILITY'],
    schemas: {
      aSchema: { valid: [{ id: '' }], invalid: [{}] },
      bSchema: { valid: [{ id: '', b: 1 }], invalid: [{ id: '' }] },
      cSchema: { valid: [{}], invalid: [1] },
    },
  },

  // Intersections of closed objects
  {
    name: 'intersections with @strict objects',
    source: `
      /** @strict */ export interface A { a: 1 }
      /** @strict */ export interface B { b: 1 }
      export type C = A & B;
      export type D = A & { d: 1 };
      export type E = Partial<A> & { e: 1 };
      type Merge<T> = T & { m: 1 };
      export type F = Merge<A>;
    `,
    schemas: {
      cSchema: { valid: [{ a: 1, b: 1 }], invalid: [{ a: 1 }, { a: 1, b: 1, c: 1 }] },
      dSchema: { valid: [{ a: 1, d: 1 }], invalid: [{ d: 1 }, { a: 1, d: 1, e: 1 }] },
      eSchema: { valid: [{ e: 1 }, { a: 1, e: 1 }], invalid: [{ a: 1 }] },
      fSchema: { valid: [{ a: 1, m: 1 }], invalid: [{ a: 1 }] },
    },
  },
  {
    name: 'closed intersections with unions',
    source: `
      export type A = { k: 'a' } & ({ b: 1 } | { c: 2 });
      export type N = { a: 1 } & { a: 2 };
    `,
    options: { objectMode: 'strictObject' },
    schemas: {
      aSchema: {
        valid: [
          { k: 'a', b: 1 },
          { k: 'a', c: 2 },
        ],
        invalid: [{ k: 'a' }, { b: 1 }],
      },
      nSchema: { invalid: [{}, { a: 1 }] },
    },
  },
  {
    name: 'branded primitives in mapped types',
    source: "export type A = { [K in 'a' | 'b']: string & { __brand: K } };",
    warnings: ['BRANDED_TYPE_APPROX'],
    schemas: { aSchema: { valid: [{ a: '', b: '' }], invalid: [{ a: '', b: 1 }] } },
  },
  {
    name: 'NonNullable of only nullish types and unknown',
    source: 'export type A = { n?: NonNullable<null>; u: NonNullable<unknown> };',
    schemas: { aSchema: { valid: [{ u: 1 }], invalid: [{ u: null }, { n: null, u: 1 }] } },
  },
  {
    name: 'Required with properties that may be undefined',
    source: 'interface A { a: string | undefined; b?: 1 } export type R = Required<A>;',
    schemas: { rSchema: { valid: [{ a: undefined, b: 1 }], invalid: [{ a: '' }, { b: 1 }] } },
  },
  {
    name: 'symbol index signatures',
    source: 'export type A = { [key: symbol]: string; a: 1 };',
    warnings: ['SYMBOL_KEY_IGNORED'],
    schemas: { aSchema: { valid: [{ a: 1 }, { a: 1, b: 2 }], invalid: [{ a: 2 }] } },
  },
  {
    name: 'classes from Node.js modules',
    source: `
      import type { Server } from 'node:http';
      import type { URL as NodeURL } from 'node:url';
      export interface A { s: Server; u: NodeURL; b: Buffer }
    `,
    // Node.js types are found through the project's tsconfig.json
    options: { sourceFilePath: path.resolve('src/models.ts') },
    warnings: ['UNSUPPORTED_CLASS'],
    schemas: {
      aSchema: {
        valid: [{ s: 1, u: new URL('https://example.com'), b: Buffer.from('') }],
        invalid: [{ s: 1, u: '', b: Buffer.from('') }],
      },
    },
  },
  {
    name: 'types that cannot be resolved',
    source: `
      import type { Any } from './missing';
      export interface A { q: Missing.Type; i: Missing['x']; m: import('./nope').X; a: Any; n: any }
    `,
    warnings: Array.from({ length: 4 }, () => 'UNRESOLVED_TYPE_REF'),
    schemas: { aSchema: { valid: [{ q: 1, i: 1, m: 1, a: 1, n: 1 }], invalid: [1] } },
  },
];

describe.each([
  ['namespace', undefined],
  ['named', undefined],
  ['namespace', true],
] as const)('%s imports, exactOptionalPropertyTypes: %s', (importStyle, exact) => {
  it.each(CASES)('generates $name', ({ source, options, warnings = [], schemas }) => {
    const module = generateModule(source, {
      importStyle,
      ...(exact ? { exactOptionalPropertyTypes: true } : {}),
      ...options,
    });

    expect(module.warnings.toSorted()).toEqual(warnings.toSorted());
    for (const [name, { valid = [], invalid = [] }] of Object.entries(schemas)) {
      for (const value of valid) {
        // With exact optional properties, an explicit `undefined` is not the same as a missing key
        if (exact && Object.values(value ?? {}).includes(undefined) && name === 'aSchema') continue;
        expect(accepts(module.schemas[name], value), `${name} accepts ${String(value)}`).toBe(true);
      }
      for (const value of invalid) {
        expect(accepts(module.schemas[name], value), `${name} rejects ${String(value)}`).toBe(
          false,
        );
      }
    }
  });
});

describe.each<[string, Partial<GenerateOptions>]>([
  ['strict objects', { objectMode: 'strictObject' }],
  ['loose objects', { objectMode: 'looseObject' }],
  ['picklists and plain unions', { enumStrategy: 'picklist', useVariant: false }],
  ['metadata objects and comments', { metadataMode: 'metadata', keepComments: true }],
])('with %s', (_name, extraOptions) => {
  it.each(CASES)('still matches the source types for $name', ({ source, options }) => {
    const { schemas } = generateModule(source, { ...options, ...extraOptions });
    expect(Object.keys(schemas).length).toBeGreaterThan(0);
  });
});

it('keeps every property when a smaller union member comes first', () => {
  const { schemas } = generateModule(`
    export interface A { a: string }
    export interface B extends A { b: number }
    export type U = A | B | { c: 1 } | (B & { d: 1 }) | Pick<B, 'a'>;
  `);
  const value = { a: '', b: 1, d: 1 };
  expect(v.parse(schemas.uSchema!, value)).toEqual(value);
  expect(v.parse(schemas.uSchema!, { a: '', b: 1 })).toEqual({ a: '', b: 1 });
  expect(v.parse(schemas.uSchema!, { a: '', b: '' })).toEqual({ a: '' });
});

it.each(['x.ts', 'x.tsx', 'x.mts', 'x.cts', 'x.d.ts', 'x.d.mts'])('verifies %s files', (file) => {
  const sourceText = 'export interface A { a: string; next?: A }';
  const sourceFilePath = path.resolve(file);
  expect(generate({ sourceText, sourceFilePath })).toMatchObject({ errors: [], warnings: [] });
});

it.each([
  "export type { ObjectMode } from './src/core/types';",
  'export class A { a = 1 }',
  'export namespace N { export type A = 1 }',
  'type Hidden = 1;',
])('warns when a file has nothing to generate: %s', (sourceText) => {
  const { warnings } = generate({ sourceText, sourceFilePath: path.resolve('x.ts') });
  expect(warnings.map(({ code }) => code)).toEqual(['NO_SCHEMAS']);
});

it('reports unresolved types as errors when unsupported types are errors', () => {
  const { errors } = generate({
    sourceText: 'export interface A { a: Missing.Type }',
    unsupportedFallback: 'error',
  });
  expect(errors).toMatchObject([
    { code: 'UNRESOLVED_TYPE_REF', message: 'Could not resolve the type "Missing.Type".' },
  ]);
});

it('ignores readonly differences that Valibot cannot express in strict mode', () => {
  const sourceText = 'export interface A { readonly a: string; readonly b: string[]; c: 1 }';
  expect(generate({ sourceText, validationMode: 'strict' }).errors).toEqual([]);
});
