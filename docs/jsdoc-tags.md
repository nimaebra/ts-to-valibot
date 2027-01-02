# JSDoc tags

Tags add rules that a TypeScript type can't express. They work on properties, interfaces, type aliases, and enums, on separate lines or all on one line:

```ts
export interface Account {
  /** @minimum 0 @maximum 150 @integer */
  age: number;

  /**
   * The public name
   * @minLength 3
   * @pattern /^[a-z0-9_]+$/i Use letters, numbers, and underscores
   */
  handle: string;
}
```

Text after the value becomes the error message. Quotes around it are optional.

A tag that doesn't fit the type (`@minimum` on a string) or has an invalid value (`@pattern /[/`) is ignored with a warning.

## Validation

| Tag                                      | Applies to               | Valibot                            |
| ---------------------------------------- | ------------------------ | ---------------------------------- |
| `@minimum`, `@maximum`                   | `number` `bigint` `Date` | `v.minValue(n)`, `v.maxValue(n)`   |
| `@exclusiveMinimum`, `@exclusiveMaximum` | `number` `bigint` `Date` | `v.gtValue(n)`, `v.ltValue(n)`     |
| `@multipleOf`                            | `number` `bigint`        | `v.multipleOf(n)`                  |
| `@integer`, `@int`                       | `number`                 | `v.integer()`                      |
| `@minLength`, `@maxLength`               | `string`, arrays         | `v.minLength(n)`, `v.maxLength(n)` |
| `@minItems`, `@maxItems`                 | `string`, arrays         | `v.minLength(n)`, `v.maxLength(n)` |
| `@minItems`, `@maxItems`                 | `Set`, `Map`             | `v.minSize(n)`, `v.maxSize(n)`     |
| `@uniqueItems`                           | arrays                   | `v.check(...)`                     |
| `@pattern`                               | `string`                 | `v.regex(...)`                     |
| `@format`                                | `string`                 | See below                          |

For `Date`, write an ISO date: `@minimum 2020-01-01`.

`@pattern` accepts `/regex/flags` or a bare expression without spaces. The `g` and `y` flags are removed, because they make repeated checks unreliable.

Lengths must be whole numbers, and `@multipleOf` must be positive. `@minLength` and `@maxLength` also work on `Set` and `Map`.

`@uniqueItems` compares objects by their JSON value, so items that are objects can't contain a `bigint`.

## Formats

| `@format`                                             | Valibot                                                |
| ----------------------------------------------------- | ------------------------------------------------------ |
| `email`, `uuid`, `ulid`, `cuid2`, `nanoid`            | The action with the same name                          |
| `url`, `uri`                                          | `v.url()`                                              |
| `ip`, `ipv4`, `ipv6`, `mac`                           | The action with the same name                          |
| `emoji`, `decimal`, `hexadecimal`, `digits`, `base64` | The action with the same name                          |
| `rfcEmail`, `slug`, `creditCard`, `bic`, `imei`       | The action with the same name                          |
| `mac48`, `mac64`, `octal`                             | The action with the same name                          |
| `isoTimeSecond`, `isoWeek`                            | The action with the same name                          |
| `hexcolor`                                            | `v.hexColor()`                                         |
| `date`, `isoDate`                                     | `v.isoDate()`                                          |
| `time`, `isoTime`                                     | `v.isoTime()`                                          |
| `date-time`, `isoTimestamp`                           | `v.isoTimestamp()`, for example `2020-01-01T00:00:00Z` |
| `isoDateTime`                                         | `v.isoDateTime()`, for example `2020-01-01T00:00`      |

Formats are not case-sensitive.

## Defaults

`@default` makes a property optional in the input and fills in the value:

```ts
export interface Settings {
  /** @default "light" */
  theme?: 'light' | 'dark';
  /** @default ["en"] */
  languages: string[];
  /** @default Role.Member */
  role: Role;
}
```

It accepts strings (quotes are optional), numbers, booleans, `null`, arrays, objects, ISO dates for `Date`, and members of enums declared in the same file. Values that don't fit the type are ignored with a warning.

## Objects

`@strict` and `@loose` on an interface override the object mode: `v.strictObject` rejects unknown keys and `v.looseObject` keeps them.

## Metadata

| Tag                                 | Valibot                            |
| ----------------------------------- | ---------------------------------- |
| `@title`                            | `v.title('...')`                   |
| `@description`, or the comment text | `v.description('...')`             |
| `@example`, can be repeated         | `v.examples([...])`                |
| `@deprecated`                       | `v.metadata({ deprecated: true })` |

An `@example` must be a value of the type, like `@default`. Other text, such as sample code, is left out with an `INVALID_EXAMPLE` warning.

Use `--metadata metadata` to write everything in one `v.metadata({...})`, or `--metadata none` to leave it out.
