import {
  type AnnotatedSchemaNode,
  type ParsedDeclaration,
  type ParsedFile,
  getChildren,
} from '../ir';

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

  propagateFlags(ordered, parsedFile);
  return { ordered, recursiveNames };
}

function markLazyRefs(annotated: AnnotatedSchemaNode, ownScc: Set<string>): void {
  const { node } = annotated;
  if (node.kind === 'ref' && !node.externalModule && ownScc.has(node.targetName)) {
    node.isLazy = true;
  }
  for (const child of getChildren(node)) markLazyRefs(child, ownScc);
}

/**
 * A schema that references another one inherits its verification limits:
 * a default inside `Address` also makes the input and output of `User` differ.
 */
export function propagateFlags(declarations: ParsedDeclaration[], parsedFile: ParsedFile): void {
  const flags = [
    'hasUnverifiableType',
    'hasDefault',
    'hasReadonly',
    'hasLooseReadonly',
    'isNarrowed',
  ] as const;
  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of declarations) {
      for (const name of declaration.dependencies) {
        const dependency = parsedFile.declarationMap.get(name);
        for (const flag of flags) {
          if (dependency?.[flag] && !declaration[flag]) {
            declaration[flag] = true;
            changed = true;
          }
        }
      }
    }
  }
}
