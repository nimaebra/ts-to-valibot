import {
  type AnnotatedSchemaNode,
  type ObjectPropertyNode,
  type ParsedDeclaration,
  type ParsedFile,
  type RefNode,
  type SchemaNode,
  createAnnotated,
  getChildren,
  primitive,
} from '../ir';
import type { ObjectMode } from '../types';

interface ObjectPassContext {
  declarations: Map<string, ParsedDeclaration>;
  objectMode: ObjectMode;
  onRecursiveUtility: (declaration: ParsedDeclaration, target: string) => void;
  current: ParsedDeclaration;
  /** Recursive declarations being copied, to stop `Partial<Tree>` inside `Tree` */
  copying: string[];
}

/**
 * Make sure `v.partial`, `v.pick`, and friends receive a plain object schema, and that
 * `...parentSchema.entries` is only used on schemas that have entries:
 *  - piped schemas are rebuilt as `v.object(schema.entries)`
 *  - recursive schemas are typed as `v.GenericSchema`, so their entries are copied
 */
export function runObjectPass(
  parsedFile: ParsedFile,
  objectMode: ObjectMode,
  onRecursiveUtility: ObjectPassContext['onRecursiveUtility'],
): void {
  for (const current of parsedFile.declarations) {
    const ctx: ObjectPassContext = {
      declarations: parsedFile.declarationMap,
      objectMode,
      onRecursiveUtility,
      current,
      copying: current.isRecursive ? [current.name] : [],
    };
    transformNode(current.schema, ctx);
  }
}

function transformNode(annotated: AnnotatedSchemaNode, ctx: ObjectPassContext): void {
  const { node } = annotated;

  if (node.kind === 'utility') {
    const target = resolvePlainObject(node.target, ctx);
    if (!target) {
      annotated.node = primitive('any').node;
      return;
    }
    node.target = target;
  }

  if (node.kind === 'object' && node.extendsRefs) inheritEntries(node, node.extendsRefs, ctx);
  for (const child of getChildren(node)) transformNode(child, ctx);
}

function resolvePlainObject(
  target: AnnotatedSchemaNode,
  ctx: ObjectPassContext,
): AnnotatedSchemaNode | undefined {
  const { node } = target;
  if (node.kind !== 'ref') return createAnnotated(node);
  if (node.externalModule) {
    return createAnnotated({ kind: 'objectFrom', mode: ctx.objectMode, source: node });
  }

  const declaration = ctx.declarations.get(node.targetName)!;
  if (declaration.isRecursive) {
    if (ctx.copying.includes(declaration.name)) {
      ctx.onRecursiveUtility(ctx.current, declaration.name);
      return undefined;
    }
    return copySchema(declaration, ctx);
  }

  const { schema } = declaration;
  if (schema.node.kind === 'ref') return resolvePlainObject(schema, ctx);
  if (schema.actions.length === 0 && !schema.metadata) return target;
  return createAnnotated({
    kind: 'objectFrom',
    mode: getObjectMode(schema.node, ctx),
    source: node,
  });
}

function getObjectMode(node: SchemaNode, ctx: ObjectPassContext): ObjectMode {
  if (node.kind === 'object' || node.kind === 'objectFrom') return node.mode;
  if (node.kind === 'utility') return getObjectMode(node.target.node, ctx);
  if (node.kind === 'ref' && !node.externalModule) {
    return getObjectMode(ctx.declarations.get(node.targetName)!.schema.node, ctx);
  }
  return ctx.objectMode;
}

/** Copy a recursive declaration's own schema, without its pipe or metadata. */
function copySchema(declaration: ParsedDeclaration, ctx: ObjectPassContext): AnnotatedSchemaNode {
  const copy = createAnnotated(structuredClone(declaration.schema.node));
  transformNode(copy, { ...ctx, copying: [...ctx.copying, declaration.name] });
  return copy;
}

function inheritEntries(
  node: Extract<SchemaNode, { kind: 'object' }>,
  parents: RefNode[],
  ctx: ObjectPassContext,
): void {
  const spreads: RefNode[] = [];
  const inherited: ObjectPropertyNode[] = [];

  const inherit = (parent: RefNode) => {
    const declaration = parent.externalModule
      ? undefined
      : ctx.declarations.get(parent.targetName)!;
    if (!declaration) {
      spreads.push(parent);
      return;
    }

    const { schema } = declaration;
    if (schema.node.kind === 'ref') {
      inherit(schema.node);
    } else if (schema.node.kind === 'record') {
      node.rest ??= structuredClone(schema.node.value);
    } else if (declaration.isRecursive) {
      const copy = copySchema(declaration, ctx).node;
      if (copy.kind !== 'object') return;
      spreads.push(...(copy.extendsRefs ?? []));
      inherited.push(...copy.entries);
      if (copy.rest) node.rest ??= copy.rest;
    } else {
      spreads.push(parent);
      const rest = schema.node.kind === 'object' ? schema.node.rest : undefined;
      if (rest) node.rest ??= structuredClone(rest);
    }
  };
  parents.forEach(inherit);

  const names = new Set(node.entries.map(({ name }) => name));
  node.entries = [...inherited.filter(({ name }) => !names.has(name)), ...node.entries];
  if (spreads.length > 0) node.extendsRefs = spreads;
  else delete node.extendsRefs;
}
