# JSDoc Tags Reference

`ts-to-valibot` supports OpenAPI-inspired JSDoc validation tags (compatible with `ts-to-zod`) plus Valibot v1 metadata tags.

Multiple tags may appear on separate lines **or** inline on a single line (e.g. `/** @minimum 0 @maximum 150 @integer */`). Emails and quoted strings containing `@` are preserved safely.

## Custom Error Messages

Most validation tags accept an optional trailing error message (quoted or unquoted):

```ts
/**
 * @minimum 0 Must be non-negative
 * @maxLength 50 "Too long"
 * @format email Invalid email address
 */
```

## Numeric Tags

| Tag | Generated Valibot v1 Action |
| --- | --- |
| `@minimum N [msg]` | `v.minValue(N, msg?)` |
| `@maximum N [msg]` | `v.maxValue(N, msg?)` |
| `@exclusiveMinimum N [msg]` | `v.gtValue(N, msg?)` |
| `@exclusiveMaximum N [msg]` | `v.ltValue(N, msg?)` |
| `@multipleOf N [msg]` | `v.multipleOf(N, msg?)` |
| `@integer [msg]` / `@int [msg]` | `v.integer(msg?)` |

## String Tags

| Tag | Generated Valibot v1 Action |
| --- | --- |
| `@minLength N [msg]` | `v.minLength(N, msg?)` |
| `@maxLength N [msg]` | `v.maxLength(N, msg?)` |
| `@pattern /re/flags [msg]` | `v.regex(/re/flags, msg?)` |
| `@pattern ^abc$ [msg]` | `v.regex(/^abc$/, msg?)` |
| `@format email [msg]` | `v.email(msg?)` |
| `@format url [msg]` / `@format uri [msg]` | `v.url(msg?)` |
| `@format uuid [msg]` | `v.uuid(msg?)` |
| `@format ulid [msg]` | `v.ulid(msg?)` |
| `@format cuid2 [msg]` | `v.cuid2(msg?)` |
| `@format nanoid [msg]` | `v.nanoid(msg?)` |
| `@format ipv4 [msg]` | `v.ipv4(msg?)` |
| `@format ipv6 [msg]` | `v.ipv6(msg?)` |
| `@format digits [msg]` | `v.digits(msg?)` |
| `@format hexColor [msg]` | `v.hexColor(msg?)` |
| `@format base64 [msg]` | `v.base64(msg?)` |
| `@format date [msg]` / `@format isoDate [msg]` | `v.isoDate(msg?)` |
| `@format time [msg]` / `@format isoTime [msg]` | `v.isoTime(msg?)` |
| `@format date-time [msg]` / `@format isoTimestamp [msg]` | `v.isoTimestamp(msg?)` |
| `@format isoDateTime [msg]` | `v.isoDateTime(msg?)` *(Valibot `YYYY-MM-DDTHH:MM`)* |

## Collection Tags

| Tag | Generated Valibot v1 Action |
| --- | --- |
| `@minItems N [msg]` | `v.minLength(N, msg?)` |
| `@maxItems N [msg]` | `v.maxLength(N, msg?)` |
| `@uniqueItems [msg]` | `v.check((items) => new Set(items).size === items.length, msg?)` *(JSON-safe Set for object arrays)* |

## Defaults & Object Strictness

| Tag | Behavior |
| --- | --- |
| `@default <value>` | Passed as the 2nd argument to `v.optional` / `v.exactOptional` / `v.nullable` / `v.nullish` (wraps required properties in `v.optional(schema, value)`) |
| `@strict` | Forces `v.strictObject(...)` for that interface or object type |
| `@loose` | Forces `v.looseObject(...)` for that interface or object type |

## Metadata Tags

Controlled by `--metadata <none|actions|metadata>` (default: `actions`).

| Tag | `actions` mode | `metadata` mode |
| --- | --- | --- |
| `@title ...` | `v.title('...')` | `v.metadata({ title: '...' })` |
| `@description ...` (or leading summary) | `v.description('...')` | `v.metadata({ description: '...' })` |
| `@example <value>` (repeatable) | `v.examples([...])` | `v.metadata({ examples: [...] })` |
| `@deprecated` | `v.metadata({ deprecated: true })` | `v.metadata({ deprecated: true })` |
