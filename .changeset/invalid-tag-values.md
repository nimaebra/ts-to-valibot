---
'ts-to-valibot': patch
---

Ignore impossible tag values, such as `@minLength -1` or `@multipleOf 0`, with a warning instead of writing them to the schema.
