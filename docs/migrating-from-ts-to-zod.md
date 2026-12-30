# Migrating from `ts-to-zod`

`ts-to-valibot` keeps the core developer experience and OpenAPI JSDoc tags of `ts-to-zod` while embracing Valibot v1 idioms.

## Option & Flag Mapping

| `ts-to-zod` | `ts-to-valibot` | Notes |
| --- | --- | --- |
| `ts-to-zod in.ts out.ts` | `ts-to-valibot in.ts out.ts` | Identical single-file CLI |
| `--all` | `--all` | Include non-exported declarations |
| `--skipValidation` | `--skip-validation` | Programmatic option is still `skipValidation` |
| `--keepComments` | `--keep-comments` | Programmatic option is still `keepComments` |
| `--config <name>` | `--config <name\|path>` | Also accepts an explicit config file path |
| `getZodSchemasFile(...)` | `getValibotSchemasFile(...)` | Returns generated Valibot v1 file |
| `getIntegrationTestFile(...)` | `getIntegrationTestFile(...)` | Uses `v.InferOutput` / `v.InferInput` |
| `ts-to-zod.config.js` | `ts-to-valibot.config.ts` | Also supports `.mts`, `.js`, `.mjs`, `.cjs` with `defineConfig` |
| *(N/A)* | `--import-style <namespace\|named>` | Named tree-shakeable Valibot imports |
| *(N/A)* | `--object-mode <object\|strictObject\|looseObject>` | Default object wrapper |
| *(N/A)* | `--enum-strategy <enum\|picklist>` | Regular TS enum strategy |
| *(N/A)* | `--metadata <none\|actions\|metadata>` | Emit `@valibot/to-json-schema` annotations |
| *(N/A)* | `--no-variant` | Disable automatic `v.variant(...)` promotion |
| *(N/A)* | `--strict` | Fail on unsupported constructs |
| *(N/A)* | `-w, --watch` | Incremental watch mode |

## Key Valibot v1 Output Differences

- **Pipes instead of method chaining**: `z.string().email().min(3)` becomes `v.pipe(v.string(), v.minLength(3), v.email())`.
- **Discriminated unions**: automatically emit `v.variant('type', [...])` when a unique literal discriminator exists across all branches.
- **Recursive schemas**: automatically emit `v.GenericSchema<MyType>` and `v.lazy(() => myTypeSchema)`.
- **Readonly modifier**: `v.readonly()` is a pipe action (`v.pipe(v.array(v.string()), v.readonly())`) rather than a wrapper.
- **Optionality**:
  - `x?: T` → `v.optional(T)` (or `v.exactOptional(T)` when `exactOptionalPropertyTypes` is enabled).
  - `x: T | undefined` (required key) → `v.undefinedable(T)`.
- **Type inference**: `z.infer<typeof S>` → `v.InferOutput<typeof S>` (and `v.InferInput<typeof S>`).
