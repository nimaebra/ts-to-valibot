# Supported types

Everything in the first two tables is checked against the source type after generation. Types in [approximations](#approximations) produce a warning.

## Basic types

| TypeScript                                       | Valibot                                                    |
| ------------------------------------------------ | ---------------------------------------------------------- |
| `string`, `number`, `boolean`, `bigint`, …       | `v.string()`, `v.number()`, `v.boolean()`, `v.bigint()`, … |
| `'a'`, `1`, `10n`, `true`                        | `v.literal(...)`                                           |
| `'a' \| 'b'`                                     | `v.picklist(['a', 'b'])`                                   |
| `enum Role`, `Role.Admin`                        | `v.enum(Role)`, `v.literal(Role.Admin)`                    |
| `const enum Role`                                | `v.picklist([...])`                                        |
| `Date`, `File`, `Blob`                           | `v.date()`, `v.file()`, `v.blob()`                         |
| `URL`, `RegExp`, `Uint8Array`, and other classes | `v.instance(...)`, for built-in classes                    |
| `` `id-${string}` ``                             | `v.pipe(v.string(), v.regex(...))`                         |

## Composed types

| TypeScript                          | Valibot                                                          |
| ----------------------------------- | ---------------------------------------------------------------- |
| `interface`, `{ ... }`              | `v.object({...})`, or the strict and loose versions              |
| `interface B extends A`             | `v.object({ ...aSchema.entries, ... })`                          |
| `a?: T`                             | `v.optional(...)`, or `v.exactOptional(...)`                     |
| `T \| null`, `T \| undefined`, both | `v.nullable(...)`, `v.undefinedable(...)`, and `v.nullish(...)`  |
| `T[]`, `Set<T>`, `Map<K, V>`        | `v.array(...)`, `v.set(...)`, `v.map(...)`                       |
| `[A, B?]`, `[A, ...B[]]`            | `v.tuple([...])`, `v.tupleWithRest([...], ...)`                  |
| `readonly T[]`, `readonly a: T`     | `v.pipe(..., v.readonly())`, unless it would make `T` readonly   |
| `Record<string, T>`                 | `v.record(v.string(), ...)`                                      |
| `Record<'a' \| 'b', T>`             | `v.object({ a: ..., b: ... })`                                   |
| `{ a: T; [key: string]: U }`        | `v.objectWithRest({ a: ... }, ...)`                              |
| `A \| B`                            | `v.variant(...)` with a discriminator, otherwise `v.union(...)`  |
| `A & B`                             | `v.intersect([...])`, or one merged object in strict mode        |
| `Partial`, `Required`               | `v.partial(...)`, `v.required(...)`                              |
| `Pick`, `Omit`                      | `v.pick(...)`, `v.omit(...)`                                     |
| `A \| B` with `type: 'a' \| 'b'`    | `v.variant(...)` too; values may not overlap between `A` and `B` |
| Recursive types                     | `v.lazy(...)`                                                    |

Other utility types, mapped and conditional types, `keyof`, `typeof`, indexed access, and instantiated generics are resolved by TypeScript first, and then converted as above.

## Approximations

| Warning                                           | What is checked instead                                                                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `TEMPLATE_LITERAL_APPROX`                         | The format of `` `id-${string}` `` is checked with a regular expression, but the schema is typed as `string`                        |
| `UNSUPPORTED_TEMPLATE_LITERAL`                    | `Uppercase<string>` and similar types are checked as a string. Add `@pattern` to be more precise                                    |
| `FUNCTION_TYPE_APPROX`                            | The value is a function; its parameters and return type are unknown                                                                 |
| `PROMISE_TYPE_APPROX`                             | The value is a promise; what it resolves to is unknown                                                                              |
| `BRANDED_TYPE_APPROX`                             | `string & { __brand: 'Id' }` is checked as a string                                                                                 |
| `TUPLE_REST_APPROX`                               | `[...string[], number]` is checked as an array of strings and numbers                                                               |
| `INDEX_KEY_APPROX`                                | Number and template literal keys are not checked, because object keys are strings                                                   |
| `SYMBOL_KEY_IGNORED`, `CALL_SIGNATURE_IGNORED`    | The rest of the object                                                                                                              |
| `CLASS_TYPE_APPROX`                               | The public members of your own classes                                                                                              |
| `ENUM_NOT_EXPORTED`, `ENUM_TYPE_APPROX`           | The enum's values, because the enum itself can't be imported                                                                        |
| `RECURSIVE_TYPE`, `RECURSIVE_UTILITY`             | Nothing at the marked position. Move the recursive part to its own non-generic type                                                 |
| `UNRESOLVED_TYPE_REF`, `UNSUPPORTED_COMPLEX_TYPE` | Nothing; see `unsupportedFallback` in [configuration](configuration.md)                                                             |
| `OBJECT_TYPE_APPROX`                              | `object` and `{}` are checked as plain objects. Arrays and class instances are copied to plain objects, and `{}` rejects primitives |
| `UNSUPPORTED_CLASS`                               | Nothing for classes that are not available globally, such as `Server` from `node:http`                                              |
| `UNSUPPORTED_PARENT`                              | The interface without that parent                                                                                                   |
| `GENERIC_DECLARATION_SKIPPED`                     | Generic types have no schema of their own; only their uses do                                                                       |

`NO_SCHEMAS` means that a file has nothing to generate, for example because it only contains classes, namespaces, or re-exports.

With `--strict`, types that can't be converted (`UNSUPPORTED_…`, `UNRESOLVED_TYPE_REF`, and `RECURSIVE_TYPE`) are errors. The other warnings stay warnings.

## Unions of overlapping objects

Valibot uses the first member of a union that matches, and drops keys that this member doesn't know. The object with more keys comes first, so `{ a } | { a; b }` keeps `b`. When each member has an optional key of its own, as in `{ a; b? } | { a; c? }`, no order works for every value and `c` is dropped. Add a discriminator, or use `looseObject`.

## Optional properties

With `exactOptionalPropertyTypes`, optional tuple elements can't be compared with the source type, and `Partial` or `Required` of an interface marked `@strict` or `@loose` uses the default object mode.
