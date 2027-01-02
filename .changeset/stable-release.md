---
'ts-to-valibot': major
---

First stable release. [Stability](https://github.com/nimaebra/ts-to-valibot/blob/main/docs/stability.md) describes what semantic versioning covers, and [diagnostics](https://github.com/nimaebra/ts-to-valibot/blob/main/docs/diagnostics.md) lists every warning and error.

Command-line flags and config files work as before. Two things changed in the API:

- `schemas` in the result of `generate()` no longer contains the internal flags `hasDefault`, `hasReadonly`, `hasUnverifiableType`, `hasLooseReadonly`, and `isNarrowed`.
- `GenerateOptions` no longer has `format`, which `generate()` ignored. It is still an option in config files; in your own code, use `formatWithPrettier`.
