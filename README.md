# ts-to-valibot

Generate clean, strictly typed, tree-shakeable **[Valibot v1](https://valibot.dev)** runtime schemas directly from TypeScript types, interfaces, and enums.

Modeled after the developer experience of [`ts-to-zod`](https://github.com/fabien0102/ts-to-zod), rebuilt natively on the TypeScript Compiler API for idiomatic `v.pipe(...)` output and modern Valibot v1 features.

## Features

- **Idiomatic Valibot v1 output**: clean `v.pipe(...)` chains (no redundant wrappers), `v.readonly()` pipe actions, `v.objectWithRest`, `v.tupleWithRest`, `v.exactOptional`, `v.undefinedable`, and `v.enum` / `v.picklist`.
- **Tree-shakeable import styles**: choose `--import-style namespace` (`import * as v from 'valibot'`, default) or `--import-style named` (minimal sorted imports with automatic reserved-keyword handling like `enum_`, `null_`, `void_`, `function_`).
- **Smart discriminated unions**: automatically promotes tagged unions to `v.variant(...)` when a unique literal discriminator exists (disable with `--no-variant`).
- **First-class recursion**: Tarjan SCC cycle detection automatically emits `v.GenericSchema<T>` annotations with `v.lazy(() => ...)` for self-recursive and mutually recursive types.
- **OpenAPI JSDoc tags & metadata**: supports numeric, string format, collection, `@default`, `@strict` / `@loose`, custom error messages, and Valibot metadata actions (`v.title`, `v.description`, `v.examples`, `v.metadata`) compatible with `@valibot/to-json-schema`.
- **Cross-file & batch config support**: `ts-to-valibot.config.ts` with `defineConfig` automatically links schema imports between generated entries.
- **Built-in type-equivalence checking**: verifies generated schemas against source TypeScript types in memory via `v.InferOutput` / `v.InferInput` (or emits a standalone test file).
- **Watch mode**: `--watch` for fast incremental regeneration during development.

## Installation

```bash
pnpm add -D ts-to-valibot
# Valibot v1 is an optional peer dependency
pnpm add valibot
```

## Quickstart

Given `src/models.ts`:

```ts
/**
 * Application user record
 * @title User
 * @strict
 */
export interface User {
  /** @format uuid */
  id: string;
  /** @format email Invalid email address */
  email: string;
  /** @minimum 18 @integer */
  age: number;
  /** @default "member" */
  role?: 'admin' | 'member' | 'guest';
}

export type Notification =
  | { type: 'email'; to: string; subject: string }
  | { type: 'sms'; phone: string };

export interface Category {
  id: string;
  parent: Category | null;
  children: Category[];
}
```

Run:

```bash
npx ts-to-valibot src/models.ts src/models.valibot.ts --import-style named
```

Generated output (`src/models.valibot.ts`):

```ts
import {
  description,
  email,
  type GenericSchema,
  integer,
  lazy,
  literal,
  minValue,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  strictObject,
  string,
  title,
  uuid,
  variant,
  array,
} from 'valibot';
import type { Category } from './models';

export const userSchema = pipe(
  strictObject({
    id: pipe(string(), uuid()),
    email: pipe(string(), email('Invalid email address')),
    age: pipe(number(), minValue(18), integer()),
    role: optional(picklist(['admin', 'member', 'guest']), 'member'),
  }),
  title('User'),
  description('Application user record'),
);

export const notificationSchema = variant('type', [
  object({ type: literal('email'), to: string(), subject: string() }),
  object({ type: literal('sms'), phone: string() }),
]);

export const categorySchema: GenericSchema<Category> = object({
  id: string(),
  parent: nullable(lazy(() => categorySchema)),
  children: array(lazy(() => categorySchema)),
});
```

## CLI Usage

```bash
# Single-file mode
npx ts-to-valibot src/models.ts src/models.valibot.ts [options]

# Multi-config mode (auto-discovers ts-to-valibot.config.{ts,mts,js,mjs,cjs})
npx ts-to-valibot [--config <name|path>] [options]
```

| Flag | Description |
| --- | --- |
| `--all` | Include non-exported top-level declarations |
| `--config <nameOrPath>` | Config file path or named entry inside `ts-to-valibot.config.*` |
| `--import-style <namespace\|named>` | Valibot import style (`namespace` default) |
| `--object-mode <object\|strictObject\|looseObject>` | Default object schema wrapper |
| `--enum-strategy <enum\|picklist>` | Strategy for regular TS enums (`const enum` always uses `picklist`) |
| `--metadata <none\|actions\|metadata>` | How JSDoc metadata is emitted (`actions` default) |
| `--no-variant` | Disable automatic `v.variant(...)` discriminated union promotion |
| `--keep-comments` | Preserve JSDoc comment blocks on generated schemas |
| `--skip-validation` | Skip in-memory TypeScript type-equivalence verification |
| `--strict` | Exit non-zero on unsupported constructs or validation errors |
| `-w, --watch` | Watch input files and regenerate on changes |
| `--no-format` | Skip optional Prettier formatting |
| `--tsconfig <path>` | Explicit `tsconfig.json` path |

## Config File

Create `ts-to-valibot.config.ts`:

```ts
import { defineConfig } from 'ts-to-valibot';

export default defineConfig([
  {
    name: 'common',
    input: 'src/types/common.ts',
    output: 'src/schemas/common.valibot.ts',
    importStyle: 'named',
  },
  {
    name: 'user',
    input: 'src/types/user.ts',
    output: 'src/schemas/user.valibot.ts',
    importStyle: 'named',
    objectMode: 'strictObject',
    testOutput: 'src/schemas/user.valibot.test-d.ts',
  },
]);
```

When `user.ts` imports types from `./common`, the generated `user.valibot.ts` automatically emits `import { addressSchema } from './common.valibot';`.

## Programmatic API

```ts
import { generate } from 'ts-to-valibot';

const result = generate({
  sourceText: `
    export interface User {
      /** @format email */
      email: string;
    }
  `,
  importStyle: 'named',
  metadataMode: 'actions',
});

if (result.errors.length > 0) {
  console.error(result.errors);
}

const schemaFile = result.getValibotSchemasFile('./models');
const testFile = result.getIntegrationTestFile('./models', './models.valibot');
```

## Using with `@valibot/to-json-schema`

With `metadataMode: 'metadata'` (or `'actions'`), generated schemas include `title`, `description`, `examples`, and `deprecated` annotations that `@valibot/to-json-schema` reads directly:

```ts
import { toJsonSchema } from '@valibot/to-json-schema';
import { userSchema } from './models.valibot';

const jsonSchema = toJsonSchema(userSchema, { errorMode: 'ignore' });
```

## Documentation

- [JSDoc Tags Reference](docs/jsdoc-tags.md)
- [Migrating from `ts-to-zod`](docs/migrating-from-ts-to-zod.md)

## License

MIT
