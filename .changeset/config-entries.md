---
'ts-to-valibot': patch
---

Fix config files with several entries. `--config <name>` now writes the same file as a full run, entries use each other's `getSchemaName` and `nameFilter`, and an entry can no longer overwrite a source file or the output of another entry.
