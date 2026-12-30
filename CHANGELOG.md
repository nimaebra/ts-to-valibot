# ts-to-valibot

## 0.1.0

First release.

- Generate Valibot 1.x schemas from TypeScript interfaces, type aliases, and enums
- Validation rules, defaults, and metadata from JSDoc tags
- `v.variant` for discriminated unions and `v.lazy` for recursive types
- Type-checks every generated schema against its source type
- Command line with watch mode, config files with linked schemas, and a `generate()` API
