# Contributing

Bug reports, ideas, and pull requests are welcome. For a bug, include the smallest TypeScript type that shows it, the output you got, and the output you expected. Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node.js 24 (see `.nvmrc`) and [pnpm](https://pnpm.io). Corepack picks the right pnpm version:

```bash
corepack enable
pnpm install
pnpm check
```

Installing also sets up Git hooks with Husky:

- `pre-commit` lints and formats staged files.
- `commit-msg` checks the commit message.
- `pre-push` runs the type check and the tests that don't need a build.

## How it works

`src/core/generate.ts` runs these steps:

1. `parser/` reads the source file with the TypeScript compiler API and turns each declaration into the nodes defined in `ir.ts`. `parse-type.ts` works on syntax, which keeps references to named types. `type-checker.ts` works on resolved types, for everything syntax can't answer.
2. `passes/` sorts declarations, finds recursion, and simplifies unions and objects.
3. `emitter/` prints the nodes as Valibot code.
4. `validator/` type-checks the result against the source types in memory.

The command line is in `src/cli/`, and the public API is `src/index.ts`.

## Commands

| Command                        | What it does                                                 |
| ------------------------------ | ------------------------------------------------------------ |
| `pnpm check`                   | Everything CI checks, except the smoke test and audit        |
| `pnpm test`, `pnpm test:watch` | Run the tests                                                |
| `pnpm test:coverage`           | Run the tests with coverage thresholds                       |
| `pnpm lint:fix`, `pnpm format` | Fix lint problems, format files                              |
| `pnpm examples`                | Regenerate `examples/` and the sample in the README          |
| `pnpm smoke:pack`              | Pack the package, install it in an empty project, and use it |

Run a single test file with `pnpm exec vitest run tests/unit/naming.test.ts`.

## Adding support for a type

Add a case to `tests/edge-cases/types.test.ts` first. Each case is a piece of TypeScript with values the schema should accept and reject. The suite generates the schema, type-checks it against the source, and runs it with Valibot, for every import style and option.

Then update [supported types](docs/supported-types.md), and run `pnpm examples` if the output changed.

When a type can't be checked exactly, warn about it. A schema should never silently accept less, or more, than its type.

## Commits and pull requests

Commits and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org), for example `fix: keep optional tuple elements`.

If your change affects users, run `pnpm changeset` and describe it in one or two sentences.

## Releases

Pushing to `main` opens or updates a version pull request with the pending changesets. After merging it, a maintainer runs the **Release** workflow with `publish` enabled. It publishes through [npm trusted publishing](https://docs.npmjs.com/trusted-publishers), without a stored token, and creates the GitHub release.
