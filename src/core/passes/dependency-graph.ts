import type { AnnotatedSchemaNode, ParsedDeclaration, ParsedFile } from '../ir';

export interface DependencyGraphResult {
  /** Declarations sorted so dependencies appear before dependents (preserving source order for ties) */
  ordered: ParsedDeclaration[];
  /** Set of declaration names participating in a cycle (self-recursive or mutually recursive) */
  recursiveNames: Set<string>;
}

/**
 * Run Tarjan's SCC algorithm on local declaration dependencies:
 * - Detect all recursive & mutually recursive declarations.
 * - Mark cyclic `ref` edges with `isLazy = true`.
 * - Return a deterministic topological ordering (dependencies first).
 */
export function analyzeDependencyGraph(parsedFile: ParsedFile): DependencyGraphResult {
  const { declarations, declarationMap } = parsedFile;
  const sourceOrder = new Map<string, number>();
  declarations.forEach((d, idx) => sourceOrder.set(d.name, idx));

  // Build adjacency list limited to included local declarations
  const adj = new Map<string, string[]>();
  for (const decl of declarations) {
    const deps: string[] = [];
    for (const dep of decl.dependencies) {
      if (declarationMap.has(dep)) {
        deps.push(dep);
      }
    }
    adj.set(decl.name, deps);
  }

  // Tarjan's SCC
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  function strongConnect(v: string): void {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      // Keep original source order inside each SCC
      comp.sort((a, b) => (sourceOrder.get(a) ?? 0) - (sourceOrder.get(b) ?? 0));
      sccs.push(comp);
    }
  }

  for (const decl of declarations) {
    if (!indices.has(decl.name)) {
      strongConnect(decl.name);
    }
  }

  // Identify cyclic declarations
  const recursiveNames = new Set<string>();
  const nodeToScc = new Map<string, Set<string>>();
  for (const comp of sccs) {
    const compSet = new Set(comp);
    for (const name of comp) {
      nodeToScc.set(name, compSet);
    }
    if (comp.length > 1) {
      for (const name of comp) recursiveNames.add(name);
    } else {
      const only = comp[0]!;
      if (adj.get(only)?.includes(only)) {
        recursiveNames.add(only);
      }
    }
  }

  // Mark declarations and cyclic ref edges as lazy
  for (const decl of declarations) {
    const isRec = recursiveNames.has(decl.name);
    decl.isRecursive = isRec;
    if (isRec) {
      const ownScc = nodeToScc.get(decl.name)!;
      markLazyRefs(decl.schema, ownScc);
    }
  }

  // Build deterministic topological order:
  // Tarjan emits SCCs in reverse topological order (dependencies before dependents),
  // which is exactly the declaration order we want!
  const ordered: ParsedDeclaration[] = [];
  for (const comp of sccs) {
    for (const name of comp) {
      const decl = declarationMap.get(name);
      if (decl) ordered.push(decl);
    }
  }

  return { ordered, recursiveNames };
}

function markLazyRefs(annotated: AnnotatedSchemaNode, ownScc: Set<string>): void {
  const n = annotated.node;
  switch (n.kind) {
    case 'ref':
      if (!n.externalModule && ownScc.has(n.targetName)) {
        n.isLazy = true;
      }
      break;
    case 'object':
      for (const entry of n.entries) {
        markLazyRefs(entry.schema, ownScc);
      }
      if (n.rest) markLazyRefs(n.rest, ownScc);
      break;
    case 'array':
      markLazyRefs(n.item, ownScc);
      break;
    case 'tuple':
      for (const item of n.items) markLazyRefs(item, ownScc);
      if (n.rest) markLazyRefs(n.rest, ownScc);
      break;
    case 'record':
      markLazyRefs(n.key, ownScc);
      markLazyRefs(n.value, ownScc);
      break;
    case 'set':
      markLazyRefs(n.value, ownScc);
      break;
    case 'map':
      markLazyRefs(n.key, ownScc);
      markLazyRefs(n.value, ownScc);
      break;
    case 'union':
    case 'variant':
    case 'intersection':
      for (const opt of n.options) markLazyRefs(opt, ownScc);
      break;
    case 'wrapper':
      markLazyRefs(n.inner, ownScc);
      break;
    case 'utility':
      markLazyRefs(n.target, ownScc);
      break;
    default:
      break;
  }
}
