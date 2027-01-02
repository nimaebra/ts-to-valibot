# Diagnostics

Every problem has a code that stays the same between versions. The command line prints `[ERROR]` or `[WARN]` with the code, the type, and the position. `generate()` returns the same information in `errors` and `warnings`.

## Errors

| Code                    | Meaning                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_SOURCE_TS…`    | The source file has a syntax error. The number is TypeScript's own error code                                                                        |
| `DUPLICATE_SCHEMA_NAME` | Two types get the same schema name. Rename one, or set `getSchemaName`                                                                               |
| `INVALID_SCHEMA_NAME`   | `getSchemaName` returned something that isn't a valid variable name                                                                                  |
| `TYPE_MISMATCH`         | The schema doesn't describe the same type as the source. This is usually a bug; please [report it](https://github.com/nimaebra/ts-to-valibot/issues) |
| `INVALID_SCHEMA_TS…`    | The generated code doesn't compile. The number is TypeScript's own error code                                                                        |

## Types that can't be converted

These are warnings, and errors with `--strict` or `unsupportedFallback: 'error'`. The value is not checked, unless the table says otherwise.

| Code                           | Meaning                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| `UNRESOLVED_TYPE_REF`          | The type doesn't exist or its import can't be found                                       |
| `RECURSIVE_TYPE`               | A type without a name of its own refers to itself, such as `Tree<string>`                 |
| `UNSUPPORTED_CLASS`            | The class isn't available globally, such as `Server` from `node:http`                     |
| `UNSUPPORTED_PARENT`           | The interface extends something that can't be converted. Its other properties are checked |
| `UNSUPPORTED_TEMPLATE_LITERAL` | `Uppercase<string>` and similar types are checked as a string                             |
| `UNSUPPORTED_COMPLEX_TYPE`     | Any other type that can't be converted                                                    |

## Types that are checked approximately

These are always warnings. [Supported types](supported-types.md#approximations) describes what is checked instead.

| Code                                    | Type                                              |
| --------------------------------------- | ------------------------------------------------- |
| `BRANDED_TYPE_APPROX`                   | `string & { __brand: 'Id' }`                      |
| `CALL_SIGNATURE_IGNORED`                | Objects that can also be called                   |
| `CLASS_TYPE_APPROX`                     | Classes with private or protected members         |
| `ENUM_NOT_EXPORTED`, `ENUM_TYPE_APPROX` | Enums that can't be imported                      |
| `FUNCTION_TYPE_APPROX`                  | Functions                                         |
| `INDEX_KEY_APPROX`                      | Number and template literal keys                  |
| `OBJECT_TYPE_APPROX`                    | `object` and `{}`                                 |
| `PROMISE_TYPE_APPROX`                   | Promises                                          |
| `RECURSIVE_UTILITY`                     | A utility type that is used inside its own target |
| `SYMBOL_KEY_IGNORED`                    | Properties with symbol keys                       |
| `TEMPLATE_LITERAL_APPROX`               | `` `id-${string}` ``                              |
| `TUPLE_REST_APPROX`                     | `[...string[], number]`                           |

## JSDoc tags

These are always warnings, and the tag is ignored.

| Code                                 | Meaning                                                            |
| ------------------------------------ | ------------------------------------------------------------------ |
| `INCOMPATIBLE_TAG`                   | The tag doesn't apply to this type, such as `@minimum` on a string |
| `INVALID_TAG_VALUE`                  | The value is missing or impossible, such as `@minLength -1`        |
| `INVALID_PATTERN`                    | `@pattern` isn't a valid regular expression                        |
| `INVALID_DEFAULT`, `INVALID_EXAMPLE` | The value doesn't fit the type                                     |
| `UNKNOWN_FORMAT`                     | The `@format` isn't in the [list](jsdoc-tags.md#formats)           |

## Other warnings

| Code                          | Meaning                                                                    |
| ----------------------------- | -------------------------------------------------------------------------- |
| `NO_SCHEMAS`                  | The file has nothing to generate, for example only classes or re-exports   |
| `GENERIC_DECLARATION_SKIPPED` | Generic types have no schema of their own; only their uses do              |
| `VALIBOT_NOT_FOUND`           | Valibot isn't installed, so the schemas were not compared with their types |
