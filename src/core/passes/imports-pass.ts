import type { AnnotatedSchemaNode, ParsedDeclaration, ParsedFile } from '../ir';

export interface PlannedImports {
  /** Runtime enum values imported from the source file */
  sourceRuntimeEnums: Set<string>;
  /** Type-only imports from the source file (for recursive `v.GenericSchema<T>` annotations) */
  sourceTypeImports: Set<string>;
  /** External schema imports: moduleSpecifier -> Set<schemaName> */
  externalSchemaImports: Map<string, Set<string>>;
  /** External runtime enum imports: moduleSpecifier -> Set<enumName> */
  externalEnumImports: Map<string, Set<string>>;
}

export function planImports(
  ordered: ParsedDeclaration[],
  parsedFile: ParsedFile,
  getSchemaName: (identifier: string) => string,
): PlannedImports {
  const result: PlannedImports = {
    sourceRuntimeEnums: new Set<string>(),
    sourceTypeImports: new Set<string>(),
    externalSchemaImports: new Map(),
    externalEnumImports: new Map(),
  };

  for (const decl of ordered) {
    if (decl.isRecursive) {
      result.sourceTypeImports.add(decl.name);
    }
    if (decl.schema.node.kind === 'enum') {
      result.sourceRuntimeEnums.add(decl.schema.node.enumName);
    }
    scanNode(decl.schema, parsedFile, getSchemaName, result);
  }

  return result;
}

function scanNode(
  annotated: AnnotatedSchemaNode,
  parsedFile: ParsedFile,
  getSchemaName: (identifier: string) => string,
  result: PlannedImports,
): void {
  const n = annotated.node;
  switch (n.kind) {
    case 'literal':
      if (n.enumRef) {
        result.sourceRuntimeEnums.add(n.enumRef.enumName);
      }
      break;
    case 'enum':
      result.sourceRuntimeEnums.add(n.enumName);
      break;
    case 'ref':
      if (n.externalModule) {
        const schemaName = getSchemaName(n.targetName);
        if (!result.externalSchemaImports.has(n.externalModule)) {
          result.externalSchemaImports.set(n.externalModule, new Set());
        }
        result.externalSchemaImports.get(n.externalModule)!.add(schemaName);
      }
      break;
    case 'object':
      if (n.extendsRefs) {
        for (const extRef of n.extendsRefs) {
          const ext = parsedFile.externalImports.get(extRef);
          if (ext?.resolvedSchemaModule) {
            const schemaName = getSchemaName(ext.importedName);
            if (!result.externalSchemaImports.has(ext.resolvedSchemaModule)) {
              result.externalSchemaImports.set(ext.resolvedSchemaModule, new Set());
            }
            result.externalSchemaImports.get(ext.resolvedSchemaModule)!.add(schemaName);
          }
        }
      }
      for (const entry of n.entries) {
        scanNode(entry.schema, parsedFile, getSchemaName, result);
      }
      if (n.rest) scanNode(n.rest, parsedFile, getSchemaName, result);
      break;
    case 'array':
      scanNode(n.item, parsedFile, getSchemaName, result);
      break;
    case 'tuple':
      for (const item of n.items) scanNode(item, parsedFile, getSchemaName, result);
      if (n.rest) scanNode(n.rest, parsedFile, getSchemaName, result);
      break;
    case 'record':
      scanNode(n.key, parsedFile, getSchemaName, result);
      scanNode(n.value, parsedFile, getSchemaName, result);
      break;
    case 'set':
      scanNode(n.value, parsedFile, getSchemaName, result);
      break;
    case 'map':
      scanNode(n.key, parsedFile, getSchemaName, result);
      scanNode(n.value, parsedFile, getSchemaName, result);
      break;
    case 'union':
    case 'variant':
    case 'intersection':
      for (const opt of n.options) scanNode(opt, parsedFile, getSchemaName, result);
      break;
    case 'wrapper':
      scanNode(n.inner, parsedFile, getSchemaName, result);
      break;
    case 'utility':
      scanNode(n.target, parsedFile, getSchemaName, result);
      break;
    default:
      break;
  }
}
