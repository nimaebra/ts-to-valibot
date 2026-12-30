# Security policy

The latest published version receives security fixes.

Please report vulnerabilities privately with [GitHub's report form](https://github.com/nimaebra/ts-to-valibot/security/advisories/new), not in a public issue. Include the affected version, a minimal reproduction, and the impact you expect.

Examples of relevant problems are source types or JSDoc comments that inject code into the generated file, and schemas that silently accept values their type doesn't allow. Report problems in Valibot or TypeScript to their maintainers.

Config files are code: `ts-to-valibot` runs them, so only use configs you trust.
