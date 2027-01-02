import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { generate } from '../../src/core/generate';
import type { GenerateOptions } from '../../src/core/types';
import { createInMemoryProgram, loadCompilerOptions } from '../../src/core/program';

/**
 * Generates random but valid types, and expects schemas that match them. Seeds are fixed, so a
 * failure can be repeated. Run more of them with `FUZZ_RUNS=5000 pnpm vitest run fuzz`.
 */
const RUNS = Number(process.env.FUZZ_RUNS ?? 200);
const FIRST_SEED = Number(process.env.FUZZ_SEED ?? 1);
const BATCH_SIZE = 50;

type Random = () => number;

/** A small seeded generator (mulberry32). */
function createRandom(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function createSource(random: Random): { source: string; options: Partial<GenerateOptions> } {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const tag = () =>
    pick([
      '',
      '',
      '',
      '/** Text */',
      '/** @default 1 */',
      '/** @default null */',
      '/** @default {} */',
      '/** @minLength 2 */',
      '/** @minimum 3 */',
      '/** @uniqueItems */',
      '/** @example 1 */',
    ]);

  const members = (depth: number): string => {
    let text = '';
    const count = Math.floor(random() * 4);
    for (let i = 0; i < count; i++) {
      const name = pick(['a', 'b', 'type', 'z']) + String(i);
      const key = `${pick(['', '', 'readonly '])}${name}${pick(['', '', '?'])}`;
      text += `\n  ${tag()} ${key}: ${type(depth - 1)};`;
    }
    return random() < 0.1 ? `${text} [key: string]: unknown;` : text;
  };
  const object = (depth: number) => `{ ${members(depth)} }`;
  const target = (depth: number) => pick(['A', 'B', object(depth)]);

  const type = (depth: number): string => {
    if (depth <= 0) {
      return pick([
        'string',
        'number',
        'boolean',
        'bigint',
        'null',
        'undefined',
        'unknown',
        'Date',
        "'x'",
        '1',
        'E',
        'E.X',
        '`a-${string}`',
        'string & { __brand: 1 }',
        'A',
        'B',
        'C',
        'D',
      ]);
    }
    const inner = () => type(depth - 1);
    return pick([
      () => type(0),
      () => object(depth),
      () => object(depth),
      () => `(${inner()})[]`,
      () => `readonly (${inner()})[]`,
      () => `(${inner()} | ${inner()})`,
      () => `(${inner()} | ${inner()} | null)`,
      () => `({ type: 'a' } & ${object(1)} | { type: 'b' })`,
      () => `(${object(depth)} & ${object(depth)})`,
      () => `(${pick(['A', 'B'])} & ${object(depth)})`,
      () => `${pick(['Partial', 'Required', 'Readonly'])}<${target(depth)}>`,
      () => `Pick<A, 'id'>`,
      () => `Omit<${pick(['A', 'B'])}, 'id'>`,
      () => `Record<${pick(['string', "'p' | 'q'"])}, ${inner()}>`,
      () => `Map<string, ${inner()}>`,
      () => `Set<${inner()}>`,
      () => `[${inner()}, ${inner()}?]`,
      () => `[${inner()}, ...(${inner()})[]]`,
      () => `NonNullable<${inner()}>`,
      () => `Exclude<${inner()}, null>`,
      () => `G<${inner()}>`,
      () => `${pick(['A', 'B'])}['id']`,
    ])();
  };

  const mode = () => pick(['', '/** Text */', '/** @strict */', '/** @loose */']);
  const source = [
    "export enum E { X = 'x', Y = 'y' }",
    'type G<T> = { g: T; h?: T };',
    `${mode()} export interface A { id: string; ${members(2)} }`,
    `${mode()} export interface B ${pick(['', 'extends A '])}{ id: string; ${members(2)} }`,
    `export type C = ${type(3)};`,
    `export type D = ${type(2)};`,
  ].join('\n');

  return {
    source,
    options: {
      importStyle: pick(['namespace', 'named']),
      objectMode: pick(['object', 'object', 'strictObject', 'looseObject']),
      metadataMode: pick(['actions', 'metadata', 'none']),
      enumStrategy: pick(['enum', 'picklist']),
      useVariant: random() < 0.8,
      exactOptionalPropertyTypes: random() < 0.3,
    },
  };
}

/** Random types can contradict each other, such as an interface that extends its own parent badly. */
function isValidSource(source: string, options: Partial<GenerateOptions>): boolean {
  const compilerOptions = {
    ...loadCompilerOptions(),
    exactOptionalPropertyTypes: options.exactOptionalPropertyTypes,
  } as ts.CompilerOptions;
  const program = createInMemoryProgram(new Map([['fuzz.ts', source]]), compilerOptions);
  return ts.getPreEmitDiagnostics(program).length === 0;
}

const batches = Array.from({ length: Math.ceil(RUNS / BATCH_SIZE) }, (_, index) => ({
  first: FIRST_SEED + index * BATCH_SIZE,
  last: FIRST_SEED + Math.min(RUNS, (index + 1) * BATCH_SIZE) - 1,
}));

describe('random types', () => {
  it.each(batches)(
    'generates matching schemas for seeds $first to $last',
    ({ first, last }) => {
      for (let seed = first; seed <= last; seed++) {
        const { source, options } = createSource(createRandom(seed));
        const { errors } = generate({ sourceText: source, ...options });
        if (errors.length === 0 || !isValidSource(source, options)) continue;
        expect.fail(
          `Seed ${seed} failed with ${JSON.stringify(options)}\n${source}\n` +
            errors.map(({ code, symbol, message }) => `${code} ${symbol}: ${message}`).join('\n'),
        );
      }
    },
    60_000,
  );
});
