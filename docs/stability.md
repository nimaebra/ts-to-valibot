# Stability

From 1.0, `ts-to-valibot` follows [semantic versioning](https://semver.org). Breaking changes to the parts below only happen in a major version.

## What is covered

- **API:** the exports of `ts-to-valibot` (`generate`, `defineConfig`, `formatWithPrettier`, `defaultGetSchemaName`, and the exported types), including option names and defaults.
- **Command line:** flags, their defaults, and the exit codes.
- **Config files:** file names, option names, and defaults.
- **Diagnostics:** the [codes](diagnostics.md), and whether a code is an error or a warning.

The exit code is `0` when every file was generated, also when there are warnings. It is `1` when a file has errors, when `--check` finds an outdated file, or when the command or config is invalid.

Everything else is internal, including files inside `dist`.

## What can change in a minor or patch version

- **The exact generated code.** Formatting, order, and the Valibot functions that are used can change.
- **More accurate schemas.** A schema can become stricter or looser when it didn't match its type before. Such fixes are listed in the changelog.
- **Support for more types.** A type that gave a warning can become fully supported, and its warning disappears.
- **New warnings and error codes**, for problems that were not reported before. `--strict` can then fail on a type that could never be checked.
- **Messages.** Use the codes in scripts, not the text.

Commit the generated files and run `ts-to-valibot --check` in CI. After an update you then see every change in a diff. Use a lockfile so that everyone generates with the same version.

## Supported versions

| Dependency | Versions                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| Node.js    | 22.18 or later in 22.x, and 24 or later                                                                 |
| TypeScript | 5.8.2 or later in 5.x, and 6.x. It is installed with this tool, so your project can use another version |
| Valibot    | 1.x                                                                                                     |
| Prettier   | 3.x, optional                                                                                           |

The oldest and the newest versions of Node.js, TypeScript, and Valibot are tested for every change. Dropping a version is a breaking change; adding one is not.

Security fixes go into the latest version, see the [security policy](../SECURITY.md).

## Moving from 0.x to 1.0

Most projects only need to update the package and generate their schemas again. Command-line flags and config files work as before.

If you call `generate()` from your own code:

- `schemas` no longer contains `hasDefault`, `hasReadonly`, `hasUnverifiableType`, `hasLooseReadonly`, and `isNarrowed`. They were internal and not documented.
- The `GenerateOptions` type no longer has `format`, which `generate()` always ignored. Use `formatWithPrettier(code, filePath)`. In config files, `format` still works.

Coming from 0.2.0 or earlier, also expect these changes from 0.2.1:

- Generated files can differ, because several schemas were corrected.
- `--strict` fails on types that can't be resolved, such as a misspelled import.
- Two config entries can't write the same file, and an output can't be the input of another entry.
