import type { AnnotatedSchemaNode, ParsedDeclaration, ParsedFile } from '../ir';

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
  const n = annotated.node;
  switch (n.kind) {
    case 'union': {
      for (const opt of n.options) transformNode(opt, declMap);
      const discriminator = detectDiscriminator(n.options, declMap);
      if (discriminator) {
        annotated.node = {
          kind: 'variant',
          discriminator,
          options: n.options,
        };
      }
      break;
    }
    case 'variant':
    case 'intersection':
      for (const opt of n.options) transformNode(opt, declMap);
      break;
    case 'object':
      for (const entry of n.entries) transformNode(entry.schema, declMap);
      if (n.rest) transformNode(n.rest, declMap);
      break;
    case 'array':
      transformNode(n.item, declMap);
      break;
    case 'tuple':
      for (const item of n.items) transformNode(item, declMap);
      if (n.rest) transformNode(n.rest, declMap);
      break;
    case 'record':
      transformNode(n.key, declMap);
      transformNode(n.value, declMap);
      break;
    case 'set':
      transformNode(n.value, declMap);
      break;
    case 'map':
      transformNode(n.key, declMap);
      transformNode(n.value, declMap);
      break;
    case 'wrapper':
      transformNode(n.inner, declMap);
      break;
    case 'utility':
      transformNode(n.target, declMap);
      break;
    default:
      break;
  }
}

export function detectDiscriminator(
  options: AnnotatedSchemaNode[],
  declMap: Map<string, ParsedDeclaration>,
): string | undefined {
  if (options.length < 2) return undefined;

  // Resolve each branch to its underlying object schema (or reject if incompatible)
  const branchEntries: Array<Map<string, string | number | boolean | bigint>> = [];
  const candidateKeys: string[] = [];

  for (let i = 0; i < options.length; i++) {
    const opt = options[i]!;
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
  seen = new Set<string>(),
): Extract<AnnotatedSchemaNode['node'], { kind: 'object' }> | undefined {
  const n = annotated.node;
  if (n.kind === 'object') {
    return n;
  }
  if (n.kind === 'ref' && !n.externalModule && !n.isLazy && !seen.has(n.targetName)) {
    const decl = declMap.get(n.targetName);
    if (!decl || decl.isRecursive) return undefined;
    if (decl.schema.actions.length > 0 || decl.schema.metadata) return undefined;
    seen.add(n.targetName);
    return resolveObjectBranch(decl.schema, declMap, seen);
  }
  return undefined;
}
