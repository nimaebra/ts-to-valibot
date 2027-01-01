import type { AnnotatedSchemaNode, EnumRefInfo, PipeActionNode, RefNode } from '../ir';
import { formatPropertyKey, isValidIdentifier, quoteString, serializeValue } from '../naming';
import type { MetadataMode } from '../types';
import type { ImportTracker } from './import-tracker';

export interface EmitContext {
  tracker: ImportTracker;
  /** Local variable that holds the referenced schema */
  getReferenceName: (reference: RefNode) => string;
  /** Local name of a type or enum imported from the source file */
  getSourceName: (identifier: string) => string;
  metadataMode: MetadataMode;
  keepComments: boolean;
}

export function emitAnnotatedNode(
  annotated: AnnotatedSchemaNode,
  ctx: EmitContext,
  indentLevel = 0,
): string {
  const pipeItems: string[] = [];

  // `v.minSize` and others don't accept readonly collections, so `v.readonly` comes last
  const isReadonly = ({ kind }: PipeActionNode) => kind === 'readonly';
  for (const action of annotated.actions.toSorted(
    (a, b) => Number(isReadonly(a)) - Number(isReadonly(b)),
  )) {
    pipeItems.push(emitAction(action, annotated.node, ctx));
  }

  // Metadata actions
  if (annotated.metadata && ctx.metadataMode !== 'none') {
    const meta = annotated.metadata;
    if (ctx.metadataMode === 'actions') {
      if (meta.title !== undefined) {
        pipeItems.push(`${ctx.tracker.use('title')}(${quoteString(meta.title)})`);
      }
      if (meta.description !== undefined) {
        pipeItems.push(`${ctx.tracker.use('description')}(${quoteString(meta.description)})`);
      }
      if (meta.examples && meta.examples.length > 0) {
        pipeItems.push(`${ctx.tracker.use('examples')}(${serializeValue(meta.examples)})`);
      }
      if (meta.deprecated) {
        pipeItems.push(`${ctx.tracker.use('metadata')}({ deprecated: true })`);
      }
    } else if (ctx.metadataMode === 'metadata') {
      const obj: Record<string, unknown> = {};
      if (meta.title !== undefined) obj.title = meta.title;
      if (meta.description !== undefined) obj.description = meta.description;
      if (meta.examples && meta.examples.length > 0) obj.examples = meta.examples;
      if (meta.deprecated) obj.deprecated = true;
      if (Object.keys(obj).length > 0) {
        pipeItems.push(`${ctx.tracker.use('metadata')}(${serializeValue(obj)})`);
      }
    }
  }

  if (pipeItems.length === 0) {
    return emitSchemaNode(annotated.node, ctx, indentLevel);
  }

  const pipeFn = ctx.tracker.use('pipe');
  const baseInline = emitSchemaNode(annotated.node, ctx, indentLevel);
  const singleLine = `${pipeFn}(${baseInline}, ${pipeItems.join(', ')})`;
  if (singleLine.length <= 90 && !singleLine.includes('\n')) {
    return singleLine;
  }

  const baseIndented = emitSchemaNode(annotated.node, ctx, indentLevel + 1);
  const ind = '  '.repeat(indentLevel);
  const innerInd = '  '.repeat(indentLevel + 1);
  return `${pipeFn}(\n${innerInd}${baseIndented},\n${pipeItems.map((p) => `${innerInd}${p}`).join(',\n')},\n${ind})`;
}

function emitSchemaNode(
  node: AnnotatedSchemaNode['node'],
  ctx: EmitContext,
  indentLevel: number,
): string {
  const { tracker } = ctx;

  switch (node.kind) {
    case 'primitive':
      return `${tracker.use(node.type)}()`;

    case 'literal': {
      if (node.enumRef) {
        return `${tracker.use('literal')}(${emitEnumMember(node.enumRef, ctx)})`;
      }
      return `${tracker.use('literal')}(${serializeValue(node.value)})`;
    }

    case 'enum':
      return `${tracker.use('enum')}(${ctx.getSourceName(node.enumName)})`;

    case 'picklist': {
      const vals = node.values.map((v) => serializeValue(v)).join(', ');
      return `${tracker.use('picklist')}([${vals}])`;
    }

    case 'ref': {
      const schemaName = ctx.getReferenceName(node);
      if (node.isLazy) {
        return `${tracker.use('lazy')}(() => ${schemaName})`;
      }
      return schemaName;
    }

    case 'instance':
      return `${tracker.use('instance')}(${node.className})`;

    case 'objectFrom':
      return `${tracker.use(node.mode)}(${ctx.getReferenceName(node.source)}.entries)`;

    case 'array': {
      const inner = emitAnnotatedNode(node.item, ctx, indentLevel);
      return `${tracker.use('array')}(${inner})`;
    }

    case 'set': {
      const inner = emitAnnotatedNode(node.value, ctx, indentLevel);
      return `${tracker.use('set')}(${inner})`;
    }

    case 'map': {
      const k = emitAnnotatedNode(node.key, ctx, indentLevel);
      const v = emitAnnotatedNode(node.value, ctx, indentLevel);
      return `${tracker.use('map')}(${k}, ${v})`;
    }

    case 'record': {
      const k = emitAnnotatedNode(node.key, ctx, indentLevel);
      const v = emitAnnotatedNode(node.value, ctx, indentLevel);
      return `${tracker.use('record')}(${k}, ${v})`;
    }

    case 'tuple': {
      const items = node.items.map((item) => emitAnnotatedNode(item, ctx, indentLevel));
      if (node.rest) {
        const rest = emitAnnotatedNode(node.rest, ctx, indentLevel);
        return `${tracker.use('tupleWithRest')}([${items.join(', ')}], ${rest})`;
      }
      return `${tracker.use('tuple')}([${items.join(', ')}])`;
    }

    case 'union': {
      const ind = '  '.repeat(indentLevel);
      const innerInd = '  '.repeat(indentLevel + 1);
      const items = node.options.map((opt) => emitAnnotatedNode(opt, ctx, indentLevel + 1));
      const single = `${tracker.use('union')}([${items.join(', ')}])`;
      if (single.length <= 90 && !single.includes('\n')) return single;
      return `${tracker.use('union')}([\n${items.map((i) => `${innerInd}${i}`).join(',\n')},\n${ind}])`;
    }

    case 'variant': {
      const ind = '  '.repeat(indentLevel);
      const innerInd = '  '.repeat(indentLevel + 1);
      const items = node.options.map((opt) => emitAnnotatedNode(opt, ctx, indentLevel + 1));
      return `${tracker.use('variant')}(${quoteString(node.discriminator)}, [\n${items.map((i) => `${innerInd}${i}`).join(',\n')},\n${ind}])`;
    }

    case 'intersection': {
      const ind = '  '.repeat(indentLevel);
      const innerInd = '  '.repeat(indentLevel + 1);
      const items = node.options.map((opt) => emitAnnotatedNode(opt, ctx, indentLevel + 1));
      const single = `${tracker.use('intersect')}([${items.join(', ')}])`;
      if (single.length <= 90 && !single.includes('\n')) return single;
      return `${tracker.use('intersect')}([\n${items.map((i) => `${innerInd}${i}`).join(',\n')},\n${ind}])`;
    }

    case 'object': {
      return emitObjectNode(node, ctx, indentLevel);
    }

    case 'wrapper': {
      const fn = tracker.use(node.wrapper);
      const inner = emitAnnotatedNode(node.inner, ctx, indentLevel);
      if (node.default) {
        const value =
          'enumRef' in node.default
            ? emitEnumMember(node.default.enumRef, ctx)
            : serializeValue(node.default.value);
        return `${fn}(${inner}, ${value})`;
      }
      return `${fn}(${inner})`;
    }

    case 'utility': {
      const fn = tracker.use(node.op);
      const target = emitAnnotatedNode(node.target, ctx, indentLevel);
      if (node.keys && node.keys.length > 0) {
        const keyList = node.keys.map((k) => quoteString(k)).join(', ');
        return `${fn}(${target}, [${keyList}])`;
      }
      return `${fn}(${target})`;
    }
  }
}

function emitObjectNode(
  node: Extract<AnnotatedSchemaNode['node'], { kind: 'object' }>,
  ctx: EmitContext,
  indentLevel: number,
): string {
  const { tracker } = ctx;
  const ind = '  '.repeat(indentLevel);
  // `objectWithRest` takes the entries as its first argument, one level deeper
  const entryLevel = node.rest ? indentLevel + 2 : indentLevel + 1;
  const propInd = '  '.repeat(entryLevel);
  const propLines: string[] = [];

  for (const reference of node.extendsRefs ?? []) {
    propLines.push(`${propInd}...${ctx.getReferenceName(reference)}.entries,`);
  }

  for (const entry of node.entries) {
    if (ctx.keepComments && entry.comment) {
      const commentLines = entry.comment.split(/\r?\n/).map((l, idx) => {
        const trimmed = l.trimStart();
        return idx === 0 ? `${propInd}${trimmed}` : `${propInd} ${trimmed}`;
      });
      propLines.push(commentLines.join('\n'));
    }
    const key = formatPropertyKey(entry.name);
    const val = emitAnnotatedNode(entry.schema, ctx, entryLevel);
    propLines.push(`${propInd}${key}: ${val},`);
  }

  const entries = propLines.length > 0 ? `{\n${propLines.join('\n')}\n` : '{';
  if (!node.rest) {
    const close = propLines.length > 0 ? `${ind}}` : '}';
    return `${tracker.use(node.mode)}(${entries}${close})`;
  }
  const argInd = '  '.repeat(indentLevel + 1);
  const rest = emitAnnotatedNode(node.rest, ctx, indentLevel + 1);
  return `${tracker.use('objectWithRest')}(\n${argInd}${entries}${argInd}},\n${argInd}${rest},\n${ind})`;
}

function emitEnumMember({ enumName, memberName }: EnumRefInfo, ctx: EmitContext): string {
  const name = ctx.getSourceName(enumName);
  return isValidIdentifier(memberName)
    ? `${name}.${memberName}`
    : `${name}[${quoteString(memberName)}]`;
}

function emitAction(
  action: PipeActionNode,
  baseNode: AnnotatedSchemaNode['node'],
  ctx: EmitContext,
): string {
  const { tracker } = ctx;

  if (action.kind === 'uniqueItems') {
    const checkFn = tracker.use('check');
    const isPrimitiveArray =
      baseNode.kind === 'array' &&
      ['primitive', 'literal', 'picklist', 'enum'].includes(baseNode.item.node.kind);
    const predicate = isPrimitiveArray
      ? '(items) => new Set(items).size === items.length'
      : '(items) => new Set(items.map((item) => JSON.stringify(item))).size === items.length';
    if (action.message) {
      return `${checkFn}(${predicate}, ${quoteString(action.message)})`;
    }
    return `${checkFn}(${predicate})`;
  }

  if (action.kind === 'readonly') {
    return `${tracker.use('readonly')}()`;
  }

  if (action.kind === 'regex') {
    const regexLiteral = String(action.args?.[0]);
    if (action.message) {
      return `${tracker.use('regex')}(${regexLiteral}, ${quoteString(action.message)})`;
    }
    return `${tracker.use('regex')}(${regexLiteral})`;
  }

  const fn = tracker.use(action.kind);
  const args: string[] = [];
  if (action.args) {
    for (const arg of action.args) {
      args.push(serializeValue(arg));
    }
  }
  if (action.message) {
    args.push(quoteString(action.message));
  }
  return `${fn}(${args.join(', ')})`;
}
