# ts-to-valibot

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
