---
'ts-to-valibot': patch
---

Ignore `@default` and `@example` values that don't fit the type, with an `INVALID_DEFAULT` or `INVALID_EXAMPLE` warning, instead of writing a schema that doesn't compile. Checks that can't apply, such as `@uniqueItems` on `any`, are ignored with a warning too.
