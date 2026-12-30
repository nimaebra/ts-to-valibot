import { type AnnotatedSchemaNode, type ParsedDeclaration, type RefNode, getChildren } from '../ir';

export interface PlannedImports {
  /** Enums imported from the source file as values */
  sourceEnums: Set<string>;
  /** Types imported from the source file, for `v.GenericSchema<T>` annotations */
  sourceTypes: Set<string>;
  /** Generated schemas imported from other files */
  externalSchemas: RefNode[];
}

/** Collect everything the generated declarations need to import. */
export function planImports(declarations: ParsedDeclaration[]): PlannedImports {
  const result: PlannedImports = {
    sourceEnums: new Set(),
    sourceTypes: new Set(),
    externalSchemas: [],
  };
  for (const declaration of declarations) {
    if (declaration.isRecursive && declaration.exportName) result.sourceTypes.add(declaration.name);
    scanNode(declaration.schema, result);
  }
  return result;
}

function scanNode({ node }: AnnotatedSchemaNode, result: PlannedImports): void {
  const references: RefNode[] = [];
  if (node.kind === 'enum') result.sourceEnums.add(node.enumName);
  if (node.kind === 'literal' && node.enumRef) result.sourceEnums.add(node.enumRef.enumName);
  if (node.kind === 'wrapper' && node.default && 'enumRef' in node.default) {
    result.sourceEnums.add(node.default.enumRef.enumName);
  }
  if (node.kind === 'ref') references.push(node);
  if (node.kind === 'objectFrom') references.push(node.source);
  if (node.kind === 'object') references.push(...(node.extendsRefs ?? []));

  result.externalSchemas.push(...references.filter(({ externalModule }) => externalModule));
  for (const child of getChildren(node)) scanNode(child, result);
}
