import {
  type AnnotatedSchemaNode,
  type ParsedDeclaration,
  type ParsedFile,
  getChildren,
} from '../ir';

const PREFERRED_DISCRIMINATORS = ['type', 'kind', 'tag', 'status', '_type', 'event'];

/**
 * Automatically promote discriminated unions to `v.variant(discriminator, options)`
 * when all branches are valid Valibot `VariantObjectOption` schemas with a shared
 * required literal discriminator whose values are mutually disjoint.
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

  // Resolve each branch to its underlying object schema (or reject if incompatible)
  const branchEntries: Map<string, string | number | boolean | bigint>[] = [];
  const candidateKeys: string[] = [];

  for (const [i, opt] of options.entries()) {
    // Valibot's VariantObjectOption forbids top-level pipe wrappers/lazy/metadata
    if (opt.actions.length > 0 || opt.metadata) return undefined;

    const resolved = resolveObjectBranch(opt, declMap);
    if (!resolved) return undefined;

    const literalProps = new Map<string, string | number | boolean | bigint>();
    for (const entry of resolved.entries) {
      if (entry.optional || entry.readonly) continue;
      if (entry.schema.actions.length > 0 || entry.schema.metadata) continue;
      if (entry.schema.node.kind === 'literal') {
        literalProps.set(entry.name, entry.schema.node.value);
      }
    }
    branchEntries.push(literalProps);

    if (i === 0) {
      for (const key of literalProps.keys()) candidateKeys.push(key);
    }
  }

  // Filter candidate keys that exist in every branch with mutually disjoint values
  const validKeys = candidateKeys.filter((key) => {
    const seenValues = new Set<string>();
    for (const map of branchEntries) {
      if (!map.has(key)) return false;
      const val = map.get(key)!;
      const sig = `${typeof val}:${String(val)}`;
      if (seenValues.has(sig)) return false;
      seenValues.add(sig);
    }
    return true;
  });

  if (validKeys.length === 0) return undefined;

  // Prefer conventional discriminator names
  for (const preferred of PREFERRED_DISCRIMINATORS) {
    if (validKeys.includes(preferred)) return preferred;
  }

  return validKeys[0];
}

function resolveObjectBranch(
  annotated: AnnotatedSchemaNode,
  declMap: Map<string, ParsedDeclaration>,
): Extract<AnnotatedSchemaNode['node'], { kind: 'object' }> | undefined {
  const n = annotated.node;
  if (n.kind === 'object') {
    return n;
  }
  if (n.kind === 'ref' && !n.externalModule && !n.isLazy) {
    const decl = declMap.get(n.targetName);
    if (!decl || decl.isRecursive) return undefined;
    if (decl.schema.actions.length > 0 || decl.schema.metadata) return undefined;
    return resolveObjectBranch(decl.schema, declMap);
  }
  return undefined;
}
