import {
  type AnnotatedSchemaNode,
  type ParsedDeclaration,
  type ParsedFile,
  type SchemaNode,
  getChildren,
} from '../ir';

/**
 * Valibot uses the first member of a union that matches, and `v.object` removes unknown keys.
 * In `{ a } | { a; b }`, the first member would silently drop `b`, so put the larger one first.
 */
export function runUnionOrderPass(parsedFile: ParsedFile): void {
  for (const { schema } of parsedFile.declarations)
    transformNode(schema, parsedFile.declarationMap);
}

function transformNode(
  { node }: AnnotatedSchemaNode,
  declarations: Map<string, ParsedDeclaration>,
): void {
  for (const child of getChildren(node)) transformNode(child, declarations);
  if (node.kind !== 'union') return;

  const ordered: { option: AnnotatedSchemaNode; keys: Set<string> | undefined }[] = [];
  for (const option of node.options) {
    const keys = getKeys(option.node, declarations, new Set());
    const index = ordered.findIndex((other) => keys && other.keys && isLarger(keys, other.keys));
    ordered.splice(index === -1 ? ordered.length : index, 0, { option, keys });
  }
  node.options = ordered.map(({ option }) => option);
}

function isLarger(keys: Set<string>, others: Set<string>): boolean {
  return keys.size > others.size && [...others].every((key) => keys.has(key));
}

/** List the keys an object schema keeps, or return undefined when that isn't known. */
function getKeys(
  node: SchemaNode,
  declarations: Map<string, ParsedDeclaration>,
  visited: Set<string>,
): Set<string> | undefined {
  const getAll = (nodes: SchemaNode[]) => {
    const all = nodes.map((child) => getKeys(child, declarations, visited));
    return all.includes(undefined) ? undefined : new Set(all.flatMap((keys) => [...keys!]));
  };

  switch (node.kind) {
    case 'object': {
      const inherited = getAll(node.extendsRefs ?? []);
      return inherited && new Set([...inherited, ...node.entries.map(({ name }) => name)]);
    }
    case 'ref': {
      const target = node.externalModule ? undefined : declarations.get(node.targetName);
      if (!target || visited.has(target.name)) return undefined;
      return getKeys(target.schema.node, declarations, new Set([...visited, target.name]));
    }
    case 'objectFrom':
      return getAll([node.source]);
    case 'intersection':
      return getAll(node.options.map((option) => option.node));
    case 'utility': {
      const keys = getAll([node.target.node]);
      const selected = new Set(node.keys);
      if (!keys || node.op === 'partial' || node.op === 'required') return keys;
      return new Set([...keys].filter((key) => selected.has(key) === (node.op === 'pick')));
    }
    default:
      return undefined;
  }
}
