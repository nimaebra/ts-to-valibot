---
'ts-to-valibot': patch
---

Support `.mts`, `.cts`, and `.tsx` inputs, files outside the `rootDir` of `tsconfig.json`, and projects that use `noLib` or `verbatimModuleSyntax`. They failed with errors before.
