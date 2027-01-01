---
'ts-to-valibot': minor
---

Use `v.variant` for more discriminated unions. Before, a JSDoc comment on one of the types was enough to turn it into `v.union`. Discriminators can now also be `readonly`, inherited, or have several values, such as `type: 'a' | 'b'`. JSON Schema shows these unions as `oneOf` instead of `anyOf`.
