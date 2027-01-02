import type { ObjectMode } from './types';

export interface SchemaMetadata {
  title?: string;
  description?: string;
  examples?: unknown[];
  deprecated?: boolean;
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
  | 'minSize'
  | 'maxSize'
  | 'regex'
  | 'email'
  | 'url'
  | 'uuid'
  | 'ulid'
  | 'cuid2'
  | 'nanoid'
  | 'ip'
  | 'ipv4'
  | 'ipv6'
  | 'mac'
  | 'emoji'
  | 'decimal'
  | 'hexadecimal'
  | 'digits'
  | 'hexColor'
  | 'base64'
  | 'isoDate'
  | 'isoTime'
  | 'isoDateTime'
  | 'isoTimestamp'
  | 'rfcEmail'
  | 'slug'
  | 'creditCard'
  | 'bic'
  | 'imei'
  | 'mac48'
  | 'mac64'
  | 'octal'
  | 'isoTimeSecond'
  | 'isoWeek'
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
  | 'file'
  | 'blob'
  | 'promise'
  | 'function';

export type LiteralValue = string | number | boolean | bigint;

export type WrapperKind =
  'optional' | 'exactOptional' | 'nullable' | 'nullish' | 'undefinedable' | 'nonNullish';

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

/** A literal default, or a reference to an enum member */
export type DefaultValue = { value: unknown } | { enumRef: EnumRefInfo };

export interface RefNode {
  kind: 'ref';
  /** Declaration name, or the exported name when `externalModule` is set */
  targetName: string;
  isLazy?: boolean;
  /** Generated schema module that exports the referenced schema */
  externalModule?: string;
  /** Name of the schema in `externalModule`, when it isn't the usual one */
  externalSchemaName?: string;
}

export type SchemaNode =
  | { kind: 'primitive'; type: PrimitiveType }
  | { kind: 'literal'; value: LiteralValue; enumRef?: EnumRefInfo }
  | {
      kind: 'object';
      mode: ObjectMode;
      entries: ObjectPropertyNode[];
      rest?: AnnotatedSchemaNode;
      /** Parents whose `.entries` are spread before `entries` */
      extendsRefs?: RefNode[];
    }
  | { kind: 'array'; item: AnnotatedSchemaNode }
  | { kind: 'tuple'; items: AnnotatedSchemaNode[]; rest?: AnnotatedSchemaNode }
  | { kind: 'record'; key: AnnotatedSchemaNode; value: AnnotatedSchemaNode }
  | { kind: 'set'; value: AnnotatedSchemaNode }
  | { kind: 'map'; key: AnnotatedSchemaNode; value: AnnotatedSchemaNode }
  | { kind: 'union'; options: AnnotatedSchemaNode[] }
  | { kind: 'variant'; discriminator: string; options: AnnotatedSchemaNode[] }
  | { kind: 'intersection'; options: AnnotatedSchemaNode[] }
  | { kind: 'enum'; enumName: string; values: (string | number)[] }
  | { kind: 'picklist'; values: (string | number | bigint)[] }
  | { kind: 'instance'; className: string }
  /** A plain object schema rebuilt from the entries of a piped one */
  | { kind: 'objectFrom'; mode: ObjectMode; source: RefNode }
  | RefNode
  | {
      kind: 'wrapper';
      wrapper: WrapperKind;
      inner: AnnotatedSchemaNode;
      /** From the `@default` tag */
      default?: DefaultValue;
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
}

export type DeclarationKind = 'type' | 'interface' | 'enum' | 'constEnum';

export interface ParsedDeclaration {
  name: string;
  kind: DeclarationKind;
  /** Name the source module exports this declaration under; undefined when it is not exported */
  exportName?: string;
  schema: AnnotatedSchemaNode;
  comment?: string;
  isRecursive: boolean;
  /** The inferred schema type cannot match the source type, so it is not verified */
  hasUnverifiableType: boolean;
  hasDefault: boolean;
  hasReadonly: boolean;
  /** `readonly` differs between the schema and the source type, which only matters in strict mode */
  hasLooseReadonly: boolean;
  /** The inferred schema type is assignable to the source type, but not the reverse */
  isNarrowed: boolean;
  /** Local declaration names this declaration references */
  dependencies: Set<string>;
  line?: number;
  column?: number;
}

export interface ExternalImportInfo {
  /** Original identifier imported from the external module */
  importedName: string;
  /** Original module specifier in the source file */
  moduleSpecifier: string;
  /** Resolved generated schema module specifier (if mapped) */
  resolvedSchemaModule?: string;
  /** Name of the schema in that module, when it isn't the usual one */
  resolvedSchemaName?: string;
  /** True if the imported type is a plain object, so its schema has `.entries` */
  isObject: boolean;
}

export interface ParsedFile {
  /** Declarations to emit */
  declarations: ParsedDeclaration[];
  externalImports: Map<string, ExternalImportInfo>;
  /** Map from local declaration name to ParsedDeclaration */
  declarationMap: Map<string, ParsedDeclaration>;
}

export function createAnnotated(
  node: SchemaNode,
  extras?: Partial<Omit<AnnotatedSchemaNode, 'node'>>,
): AnnotatedSchemaNode {
  return { node, ...extras, actions: extras?.actions ? [...extras.actions] : [] };
}

export function primitive(type: PrimitiveType): AnnotatedSchemaNode {
  return createAnnotated({ kind: 'primitive', type });
}

export function isPrimitive(annotated: AnnotatedSchemaNode, type: PrimitiveType): boolean {
  return annotated.node.kind === 'primitive' && annotated.node.type === type;
}

/** Return the direct child schemas of a node. */
export function getChildren(node: SchemaNode): AnnotatedSchemaNode[] {
  switch (node.kind) {
    case 'object':
      return [...node.entries.map((entry) => entry.schema), ...(node.rest ? [node.rest] : [])];
    case 'array':
      return [node.item];
    case 'tuple':
      return [...node.items, ...(node.rest ? [node.rest] : [])];
    case 'set':
      return [node.value];
    case 'record':
    case 'map':
      return [node.key, node.value];
    case 'union':
    case 'variant':
    case 'intersection':
      return node.options;
    case 'wrapper':
      return [node.inner];
    case 'utility':
      return [node.target];
    case 'primitive':
    case 'literal':
    case 'enum':
    case 'picklist':
    case 'instance':
    case 'objectFrom':
    case 'ref':
      return [];
  }
}
