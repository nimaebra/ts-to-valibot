# ts-to-valibot

## 1.0.0

### Major Changes

- 82f639b: First stable release. [Stability](https://github.com/nimaebra/ts-to-valibot/blob/main/docs/stability.md) describes what semantic versioning covers, and [diagnostics](https://github.com/nimaebra/ts-to-valibot/blob/main/docs/diagnostics.md) lists every warning and error.

  Command-line flags and config files work as before. Two things changed in the API:

  - `schemas` in the result of `generate()` no longer contains the internal flags `hasDefault`, `hasReadonly`, `hasUnverifiableType`, `hasLooseReadonly`, and `isNarrowed`.
  - `GenerateOptions` no longer has `format`, which `generate()` ignored. It is still an option in config files; in your own code, use `formatWithPrettier`.

## 0.2.1

### Patch Changes

- 3a0064f: Fix config files with several entries. `--config <name>` now writes the same file as a full run, entries use each other's `getSchemaName` and `nameFilter`, and an entry can no longer overwrite a source file or the output of another entry.
- 3a0064f: Use `.editorconfig` when formatting, and warn when Prettier fails instead of silently skipping it.
- 8de0452: Support `.mts`, `.cts`, and `.tsx` inputs, files outside the `rootDir` of `tsconfig.json`, and projects that use `noLib` or `verbatimModuleSyntax`. They failed with errors before.
- 5c42449: Warn about problems that were silent: types that can't be resolved (`UNRESOLVED_TYPE_REF`, an error with `--strict`), files without anything to generate (`NO_SCHEMAS`), classes that can't be checked (`UNSUPPORTED_CLASS`), and `object` or `{}` (`OBJECT_TYPE_APPROX`).
- 5c42449: Ignore `@default` and `@example` values that don't fit the type, with an `INVALID_DEFAULT` or `INVALID_EXAMPLE` warning, instead of writing a schema that doesn't compile. Checks that can't apply, such as `@uniqueItems` on `any`, are ignored with a warning too.
- 5c42449: Fix errors for valid types: `readonly` properties with arrays, tuples, maps, or sets, recursive types with template literals, brands, or private enums, and types that use a utility type on themselves.
- 5c42449: Fix schemas that rejected valid data or lost part of it: intersections with `@strict` objects, unions where a smaller object came before a larger one, classes imported from modules, symbol index signatures, branded types in mapped types, and `Required` with properties that may be `undefined`.

## 0.2.0

### Minor Changes

- cfb8fa9: Add `--check`, which writes nothing and fails when a generated file is missing or outdated. Use it in CI to make sure that the schemas were regenerated.
- acf1e84: Support more JSDoc rules: `@minItems` and `@maxItems` on `Set` and `Map`, and the formats `rfcEmail`, `slug`, `creditCard`, `bic`, `imei`, `mac48`, `mac64`, `octal`, `isoTimeSecond`, and `isoWeek`.
- ef350f8: Use `v.variant` for more discriminated unions. Before, a JSDoc comment on one of the types was enough to turn it into `v.union`. Discriminators can now also be `readonly`, inherited, or have several values, such as `type: 'a' | 'b'`. JSON Schema shows these unions as `oneOf` instead of `anyOf`.
- f330c7c: Check template literal types. `` `id-${string}` `` now becomes a string with a regular expression, so strings that don't match are rejected, and `` `${'s' | 'm'}-size` `` becomes a picklist. `--strict` accepts both.
- e15fa2c: Watch mode now also follows the files that an input imports. `generate()` returns them as `dependencies`, for use in your own build tools.

### Patch Changes

- acf1e84: Ignore impossible tag values, such as `@minLength -1` or `@multipleOf 0`, with a warning instead of writing them to the schema.

## 0.1.0

First release.

- Generate Valibot 1.x schemas from TypeScript interfaces, type aliases, and enums
- Validation rules, defaults, and metadata from JSDoc tags
- `v.variant` for discriminated unions and `v.lazy` for recursive types
- Type-checks every generated schema against its source type
- Command line with watch mode, config files with linked schemas, and a `generate()` API
