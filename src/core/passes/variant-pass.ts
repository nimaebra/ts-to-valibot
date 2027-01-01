import {
  type AnnotatedSchemaNode,
  type LiteralValue,
  type ObjectPropertyNode,
  type ParsedDeclaration,
  type ParsedFile,
  type RefNode,
  createAnnotated,
  getChildren,
} from '../ir';

const PREFERRED_DISCRIMINATORS = ['type', 'kind', 'tag', 'status', '_type', 'event'];

/**
 * Automatically promote discriminated unions to `v.variant(discriminator, options)` when every
 * branch is an object with a shared required key whose possible values don't overlap.
 */
export function runVariantPass(parsedFile: ParsedFile, enabled: boolean): void {
  if (!enabled) return;
  for (const decl of parsedFile.declarations) {
    transformNode(decl.schema, parsedFile.declarationMap);
  }
}

function transformNode(
  annotated: AnnotatedSchemaNode,
  declMap: Map<string, ParsedDeclaration>,
): void {
  const { node } = annotated;
  for (const child of getChildren(node)) transformNode(child, declMap);
  if (node.kind !== 'union') return;

  const discriminator = detectDiscriminator(node.options, declMap);
  if (discriminator !== undefined) {
    annotated.node = { kind: 'variant', discriminator, options: node.options };
  }
}

export function detectDiscriminator(
  options: AnnotatedSchemaNode[],
  declMap: Map<string, ParsedDeclaration>,
): string | undefined {
  if (options.length < 2) return undefined;

  const branches: Map<string, Set<string>>[] = [];
  for (const option of options) {
    const entries = getBranchEntries(option, declMap);
    if (!entries) return undefined;
    const values = new Map<string, Set<string>>();
    for (const [name, entry] of entries) {
      const entryValues = entry.optional ? undefined : getLiteralValues(entry.schema, declMap);
      if (entryValues) values.set(name, entryValues);
    }
    branches.push(values);
  }

  const validKeys = [...branches[0]!.keys()].filter((key) => {
    const seen = new Set<string>();
    return branches.every((branch) => {
      const values = branch.get(key);
      if (!values || [...values].some((value) => seen.has(value))) return false;
      for (const value of values) seen.add(value);
      return true;
    });
  });
  return PREFERRED_DISCRIMINATORS.find((name) => validKeys.includes(name)) ?? validKeys[0];
}

/** Return the properties of an object branch, including inherited ones. */
function getBranchEntries(
  { node }: AnnotatedSchemaNode,
  declMap: Map<string, ParsedDeclaration>,
): Map<string, ObjectPropertyNode> | undefined {
  if (node.kind === 'ref') {
    const target = resolveReference(node, declMap);
    return target && getBranchEntries(target, declMap);
  }
  if (node.kind !== 'object') return undefined;

  const entries = new Map<string, ObjectPropertyNode>();
  for (const parent of node.extendsRefs ?? []) {
    for (const [name, entry] of getBranchEntries(createAnnotated(parent), declMap) ?? []) {
      entries.set(name, entry);
    }
  }
  for (const entry of node.entries) entries.set(entry.name, entry);
  return entries;
}

/** Return every value a schema accepts, or undefined when they can't be listed. */
function getLiteralValues(
  { node, actions }: AnnotatedSchemaNode,
  declMap: Map<string, ParsedDeclaration>,
): Set<string> | undefined {
  if (actions.some(({ kind }) => kind !== 'readonly')) return undefined;
  const toKeys = (values: readonly LiteralValue[]) =>
    new Set(values.map((value) => `${typeof value}:${value}`));

  switch (node.kind) {
    case 'literal':
      return toKeys([node.value]);
    case 'picklist':
    case 'enum':
      return toKeys(node.values);
    case 'primitive':
      return node.type === 'boolean' ? toKeys([true, false]) : undefined;
    case 'ref': {
      const target = resolveReference(node, declMap);
      return target && getLiteralValues(target, declMap);
    }
    case 'union': {
      const values = new Set<string>();
      for (const option of node.options) {
        const optionValues = getLiteralValues(option, declMap);
        if (!optionValues) return undefined;
        for (const value of optionValues) values.add(value);
      }
      return values;
    }
    default:
      return undefined;
  }
}

/** Follow a reference to a local schema. Lazy and recursive schemas have no usable entries. */
function resolveReference(
  reference: RefNode,
  declMap: Map<string, ParsedDeclaration>,
): AnnotatedSchemaNode | undefined {
  if (reference.externalModule || reference.isLazy) return undefined;
  const declaration = declMap.get(reference.targetName);
  return declaration?.isRecursive ? undefined : declaration?.schema;
}
