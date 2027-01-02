export type ImportStyle = 'namespace' | 'named';
export type ObjectMode = 'object' | 'strictObject' | 'looseObject';
export type EnumStrategy = 'enum' | 'picklist';
export type UnsupportedFallback = 'any' | 'unknown' | 'error';
export type MetadataMode = 'none' | 'actions' | 'metadata';
export type ValidationMode = 'assignable' | 'strict';

export interface GenerateOptions {
  /** TypeScript source text to parse */
  sourceText: string;
  /** Optional real or virtual file path (enables cross-file and tsconfig resolution) */
  sourceFilePath?: string;
  /** Optional path to tsconfig.json (auto-discovered from sourceFilePath when omitted) */
  tsconfigPath?: string;
  /** Map source import specifiers to their generated schema import paths */
  resolveImportPath?: (importPath: string, fromFile: string) => string | undefined;

  /** Customize schema variable names (default: camelCase + 'Schema') */
  getSchemaName?: (identifier: string) => string;
  /** Filter which declarations are emitted */
  nameFilter?: (identifier: string) => boolean;
  /** Include non-exported top-level declarations (CLI: --all) */
  includeNonExported?: boolean;
  /** Preserve JSDoc comment blocks above generated schemas */
  keepComments?: boolean;

  /** Valibot import style: 'namespace' (`import * as v`) or 'named' (tree-shakeable) */
  importStyle?: ImportStyle;
  /** Default object wrapper for interfaces and object type literals */
  objectMode?: ObjectMode;
  /** Strategy for regular TS enums (`const enum` always emits `picklist`) */
  enumStrategy?: EnumStrategy;
  /** Automatically promote discriminated unions to `v.variant(...)` */
  useVariant?: boolean;
  /** How to emit JSDoc metadata (`@title`, `@description`, `@example`, `@deprecated`) */
  metadataMode?: MetadataMode;
  /** Match TypeScript's `exactOptionalPropertyTypes` semantics (auto-inferred from tsconfig if omitted) */
  exactOptionalPropertyTypes?: boolean;

  /** Behavior when encountering unsupported TypeScript constructs */
  unsupportedFallback?: UnsupportedFallback;
  /** Skip in-memory TypeScript type-equivalence validation */
  skipValidation?: boolean;
  /** How strictly type-equivalence is checked */
  validationMode?: ValidationMode;
  /** CLI only: format generated files with Prettier when it is installed */
  format?: boolean;
  /** Header comment emitted at the top of generated files, or false to disable */
  headerComment?: string | false;
}

/** A schema in another generated file. Used by the CLI to link config entries. */
export interface LinkedSchema {
  module: string;
  schemaName: string;
  isRecursive: boolean;
}

/** Find the schema of an imported type, or return undefined to convert the type itself. */
export type SchemaLinker = (
  importPath: string,
  fromFile: string,
  importedName: string,
) => LinkedSchema | undefined;

export interface Diagnostic {
  level: 'error' | 'warning';
  code: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  symbol?: string;
}

export interface GeneratedSchemaInfo {
  /** Original TypeScript declaration name */
  sourceName: string;
  /** Generated Valibot schema variable name */
  schemaName: string;
  /** Whether the declaration is exported in the source file */
  exported: boolean;
  /** Whether the schema participates in a recursive cycle (`v.lazy`) */
  isRecursive: boolean;
  /** Declaration kind */
  kind: 'type' | 'interface' | 'enum' | 'constEnum';
  /** Whether the schema has a default value that causes input/output divergence */
  hasDefault?: boolean;
  /** Whether the schema contains constructs whose exact types cannot be verified at runtime */
  hasUnverifiableType?: boolean;
  /** Whether the schema contains readonly actions that diverge input/output types */
  hasReadonly?: boolean;
  /** Whether `readonly` differs between the schema and the source type */
  hasLooseReadonly?: boolean;
  /** Whether the schema type is narrower than the source type (checked in one direction) */
  isNarrowed?: boolean;
  /** Name the source module exports the declaration under, when it differs from `sourceName` */
  exportName?: string;
}

export interface GenerateResult {
  /** Returns the generated Valibot schema file content */
  getValibotSchemasFile: (sourceImportPath: string) => string;
  /** Returns a standalone TypeScript file verifying schema types match source types */
  getIntegrationTestFile: (sourceImportPath: string, schemaImportPath: string) => string;
  /** Metadata about each generated schema */
  schemas: GeneratedSchemaInfo[];
  /** Fatal/validation errors */
  errors: Diagnostic[];
  /** Actionable warnings for unsupported or approximate constructs */
  warnings: Diagnostic[];
  /** Absolute paths of the project files the source file imports, directly or through others */
  dependencies: string[];
}

export interface ConfigEntry extends Omit<GenerateOptions, 'sourceText' | 'sourceFilePath'> {
  /** Optional entry name for `--config <name>` filtering */
  name?: string;
  /** Source TypeScript file path */
  input: string;
  /** Destination Valibot schema file path */
  output: string;
  /** Optional destination path for standalone type-equivalence test file */
  testOutput?: string;
}

export type TsToValibotConfig = ConfigEntry | ConfigEntry[];

export function defineConfig(config: TsToValibotConfig): TsToValibotConfig {
  return config;
}
