import { describe, expect, it } from 'vitest';
import { type ParsedDeclaration, type ParsedFile, createAnnotated } from '../../src/core/ir';
import { analyzeDependencyGraph } from '../../src/core/passes/dependency-graph';

function makeDecl(name: string, deps: string[]): ParsedDeclaration {
  return {
    name,
    kind: 'type',
    exportName: name,
    schema:
      deps.length === 1
        ? createAnnotated({ kind: 'ref', targetName: deps[0]! })
        : createAnnotated({
            kind: 'object',
            mode: 'object',
            entries: deps.map((d) => ({
              name: d.toLowerCase(),
              optional: false,
              readonly: false,
              schema: createAnnotated({ kind: 'ref', targetName: d }),
            })),
          }),
    isRecursive: false,
    hasUnverifiableType: false,
    hasDefault: false,
    hasReadonly: false,
    hasLooseReadonly: false,
    isNarrowed: false,
    dependencies: new Set(deps),
  };
}

function makeFile(decls: ParsedDeclaration[]): ParsedFile {
  return {
    declarations: decls,
    externalImports: new Map(),
    declarationMap: new Map(decls.map((d) => [d.name, d])),
  };
}

describe('analyzeDependencyGraph', () => {
  it('topologically sorts dependencies before dependents', () => {
    const file = makeFile([makeDecl('C', ['B']), makeDecl('B', ['A']), makeDecl('A', [])]);
    const { ordered, recursiveNames } = analyzeDependencyGraph(file);

    expect(ordered.map((d) => d.name)).toEqual(['A', 'B', 'C']);
    expect(recursiveNames.size).toBe(0);
  });

  it('detects self-recursive declarations and marks ref as lazy', () => {
    const node = makeDecl('TreeNode', ['TreeNode']);
    const file = makeFile([node]);
    const { recursiveNames } = analyzeDependencyGraph(file);

    expect(recursiveNames).toEqual(new Set(['TreeNode']));
    expect(node.isRecursive).toBe(true);
    expect(node.schema.node.kind === 'ref' && node.schema.node.isLazy).toBe(true);
  });

  it('detects mutually recursive cycles (A <-> B)', () => {
    const a = makeDecl('Alpha', ['Beta']);
    const b = makeDecl('Beta', ['Alpha']);
    const c = makeDecl('Root', ['Alpha']);
    const file = makeFile([c, a, b]);
    const { ordered, recursiveNames } = analyzeDependencyGraph(file);

    expect(recursiveNames).toEqual(new Set(['Alpha', 'Beta']));
    expect(c.isRecursive).toBe(false);
    expect(ordered.map((d) => d.name)).toEqual(['Alpha', 'Beta', 'Root']);
  });
});
