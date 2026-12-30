import type { ObjectMode } from './types';

export interface SchemaMetadata {
  title?: string;
  description?: string;
  examples?: unknown[];
  deprecated?: boolean;
  custom?: Record<string, unknown>;
}

export type PipeActionKind =
  | 'minValue'
  | 'maxValue'
  | 'gtValue'
  | 'ltValue'
  | 'multipleOf'
  | 'integer'
  | 'minLength'
  | 'maxLength'
  | 'regex'
  | 'email'
  | 'url'
  | 'uuid'
  | 'ulid'
  | 'cuid2'
  | 'nanoid'
  | 'ipv4'
  | 'ipv6'
  | 'digits'
  | 'hexColor'
  | 'base64'
  | 'isoDate'
  | 'isoTime'
  | 'isoDateTime'
  | 'isoTimestamp'
  | 'uniqueItems'
  | 'readonly';

export interface PipeActionNode {
  kind: PipeActionKind;
  args?: unknown[];
  message?: string;
}

export type PrimitiveType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'bigint'
  | 'symbol'
  | 'undefined'
  | 'null'
  | 'void'
  | 'any'
  | 'unknown'
  | 'never'
  | 'date'
  | 'promise'
  | 'function';

export type LiteralValue = string | number | boolean | bigint;

export type WrapperKind =
  | 'optional'
  | 'exactOptional'
  | 'nullable'
  | 'nullish'
  | 'undefinedable'
  | 'nonNullable'
  | 'nonOptional'
  | 'nonNullish';

export type UtilityOp = 'partial' | 'required' | 'pick' | 'omit';

export interface ObjectPropertyNode {
  name: string;
  optional: boolean;
  readonly: boolean;
  schema: AnnotatedSchemaNode;
  comment?: string;
}

export interface EnumRefInfo {
  enumName: string;
  memberName: string;
}

export type SchemaNode =
  | { kind: 'primitive'; type: PrimitiveType }
  | { kind: 'literal'; value: LiteralValue; enumRef?: EnumRefInfo }
  | {
      kind: 'object';
      mode: ObjectMode;
      entries: ObjectPropertyNode[];
      rest?: AnnotatedSchemaNode;
      extendsRefs?: string[];
    }
  | { kind: 'array'; item: AnnotatedSchemaNode }
  | { kind: 'tuple'; items: AnnotatedSchemaNode[]; rest?: AnnotatedSchemaNode }
  | { kind: 'record'; key: AnnotatedSchemaNode; value: AnnotatedSchemaNode }
  | { kind: 'set'; value: AnnotatedSchemaNode }
  | { kind: 'map'; key: AnnotatedSchemaNode; value: AnnotatedSchemaNode }
  | { kind: 'union'; options: AnnotatedSchemaNode[] }
  | { kind: 'variant'; discriminator: string; options: AnnotatedSchemaNode[] }
  | { kind: 'intersection'; options: AnnotatedSchemaNode[] }
  | { kind: 'enum'; enumName: string }
  | { kind: 'picklist'; values: Array<string | number | bigint> }
  | {
      kind: 'ref';
      targetName: string;
      isLazy?: boolean;
      externalModule?: string;
      /** True when referencing a runtime enum value from another module */
      isEnumValue?: boolean;
    }
  | {
      kind: 'wrapper';
      wrapper: WrapperKind;
      inner: AnnotatedSchemaNode;
      defaultValue?: unknown;
      hasDefault?: boolean;
    }
  | {
      kind: 'utility';
      op: UtilityOp;
      target: AnnotatedSchemaNode;
      keys?: string[];
    };

export interface AnnotatedSchemaNode {
  node: SchemaNode;
  actions: PipeActionNode[];
  metadata?: SchemaMetadata;
  comment?: string;
  /** Override object mode from `@strict` / `@loose` JSDoc tag */
  objectModeOverride?: ObjectMode;
  /** Default value from `@default` JSDoc tag (pending attachment to wrapper) */
  defaultValue?: unknown;
  hasDefault?: boolean;
}

export interface ParsedDeclaration {
  name: string;
  kind: 'type' | 'interface' | 'enum' | 'constEnum';
  exported: boolean;
  schema: AnnotatedSchemaNode;
  comment?: string;
  isRecursive: boolean;
  hasUnverifiableType: boolean;
  hasDefault: boolean;
  hasReadonly: boolean;
  hasOptionalTuple?: boolean;
  /** Source enum values for `enum` / `const enum` */
  enumMembers?: Array<{ name: string; value: string | number }>;
  /** Local declaration names this declaration references */
  dependencies: Set<string>;
  /** True if the declaration has uninstantiated type parameters */
  hasTypeParameters?: boolean;
  /** Line/column for diagnostics */
  line?: number;
  column?: number;
  file?: string;
}

export interface ExternalImportInfo {
  /** Original identifier imported from the external module */
  importedName: string;
  /** Local identifier alias inside the source file */
  localName: string;
  /** Original module specifier in the source file */
  moduleSpecifier: string;
  /** Resolved generated schema module specifier (if mapped) */
  resolvedSchemaModule?: string;
  /** True if `import type` in source */
  isTypeOnly: boolean;
  /** True if the imported symbol is a runtime enum */
  isEnum: boolean;
}

export interface ParsedFile {
  declarations: ParsedDeclaration[];
  externalImports: Map<string, ExternalImportInfo>;
  /** Map from local declaration name to ParsedDeclaration */
  declarationMap: Map<string, ParsedDeclaration>;
}

export function createAnnotated(
  node: SchemaNode,
  extras?: Partial<Omit<AnnotatedSchemaNode, 'node'>>,
): AnnotatedSchemaNode {
  return {
    node,
    actions: extras?.actions ? [...extras.actions] : [],
    ...(extras?.metadata ? { metadata: extras.metadata } : {}),
    ...(extras?.comment ? { comment: extras.comment } : {}),
    ...(extras?.objectModeOverride ? { objectModeOverride: extras.objectModeOverride } : {}),
    ...(extras?.hasDefault ? { hasDefault: true, defaultValue: extras.defaultValue } : {}),
  };
}
