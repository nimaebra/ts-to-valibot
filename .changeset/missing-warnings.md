---
'ts-to-valibot': patch
---

Warn about problems that were silent: types that can't be resolved (`UNRESOLVED_TYPE_REF`, an error with `--strict`), files without anything to generate (`NO_SCHEMAS`), classes that can't be checked (`UNSUPPORTED_CLASS`), and `object` or `{}` (`OBJECT_TYPE_APPROX`).
