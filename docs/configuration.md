# Configuration

`ts-to-valibot` looks for `ts-to-valibot.config.ts` (or `.mts`, `.js`, `.mjs`, `.cjs`) in the current directory. The default export is one entry or an array of entries:

```ts
import { defineConfig } from 'ts-to-valibot';

export default defineConfig([
  { name: 'user', input: 'src/user.ts', output: 'src/user.valibot.ts' },
  { name: 'order', input: 'src/order.ts', output: 'src/order.valibot.ts' },
]);
```

Paths are relative to the directory you run the command in. Run a single entry with `--config user`, or use another file with `--config path/to/config.ts`.

Command-line flags override the config. The `--no-variant` and `--no-format` flags can only turn a feature off.

## Entry options

| Option                       | Default              | Description                                                                                          |
| ---------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| `input`                      | required             | TypeScript file to read                                                                              |
| `output`                     | required             | File to write the schemas to                                                                         |
| `name`                       |                      | Name for `--config <name>`                                                                           |
| `testOutput`                 |                      | Also write a file that fails to compile when a schema no longer matches its type                     |
| `importStyle`                | `'namespace'`        | `'namespace'` writes `import * as v`; `'named'` imports only what is used                            |
| `objectMode`                 | `'object'`           | `'object'` drops unknown keys, `'strictObject'` rejects them, `'looseObject'` keeps them             |
| `enumStrategy`               | `'enum'`             | `'enum'` imports the enum and uses `v.enum`; `'picklist'` copies its values                          |
| `metadataMode`               | `'actions'`          | `'actions'` writes `v.title(...)` and others, `'metadata'` one `v.metadata({...})`, `'none'` nothing |
| `useVariant`                 | `true`               | Use `v.variant` for discriminated unions                                                             |
| `includeNonExported`         | `false`              | Also generate schemas for declarations that are not exported                                         |
| `nameFilter`                 |                      | `(name) => boolean`. Types that a selected type needs are always included                            |
| `getSchemaName`              | `User → userSchema`  | `(name) => string`                                                                                   |
| `keepComments`               | `false`              | Copy JSDoc comments to the schemas                                                                   |
| `headerComment`              | generated-by comment | Text for the top of the file, or `false`                                                             |
| `format`                     | `true`               | Format with Prettier and `.editorconfig` when Prettier is installed                                  |
| `tsconfigPath`               | closest file         | Path to `tsconfig.json`                                                                              |
| `exactOptionalPropertyTypes` | from `tsconfig.json` | Write `v.exactOptional` for optional properties                                                      |
| `resolveImportPath`          |                      | See [imports](#imports-between-files)                                                                |
| `unsupportedFallback`        | `'unknown'`          | What to use for types that can't be converted: `'unknown'`, `'any'`, or `'error'`                    |
| `skipValidation`             | `false`              | Skip checking the schemas against the source types                                                   |
| `validationMode`             | `'assignable'`       | `'strict'` requires identical types instead of mutually assignable ones                              |

`generate()` accepts the same options, except `input`, `output`, `testOutput`, `name`, and `format`. It takes `sourceText` and an optional `sourceFilePath` instead, and doesn't write files.

## Imports between files

When one input imports a type from another input with a relative path, the generated files import each other's schemas. For imports the tool can't match, such as path aliases or schemas in another package, set `resolveImportPath`:

```ts
export default defineConfig({
  input: 'src/order.ts',
  output: 'src/order.valibot.ts',
  resolveImportPath: (importPath) => (importPath === '@app/user' ? '@app/user.valibot' : undefined),
});
```

Return `undefined` to expand the imported type in place.

Types that the other entry doesn't generate, for example because of its `nameFilter`, are also expanded in place. With `--config <name>`, the entry still imports the schemas of the others, so generate those too.

Two entries can't write the same file, and an output can't be the input of another entry.

Projects with `module` or `moduleResolution` set to `Node16`, `NodeNext`, or similar get `.js` extensions in relative imports.

## Validation

Unless you skip it, every generated schema is compared with its source type using your compiler options in strict mode. Nothing is written for this check.

- `TYPE_MISMATCH`: the schema doesn't describe the same type. Please [report it](https://github.com/nimaebra/ts-to-valibot/issues); it's usually a bug in this tool.
- `INVALID_SCHEMA_TS…`: the generated code doesn't compile.

All codes are listed in [diagnostics](diagnostics.md).

Schemas with approximations, which come with a warning, are not compared.

By default, files are written even when there are errors, so that you can look at the result. With `--strict`, nothing is written. A source file with syntax errors never replaces existing output.
