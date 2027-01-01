---
'ts-to-valibot': minor
---

Check template literal types. `` `id-${string}` `` now becomes a string with a regular expression, so strings that don't match are rejected, and `` `${'s' | 'm'}-size` `` becomes a picklist. `--strict` accepts both.
