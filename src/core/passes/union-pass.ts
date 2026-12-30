import {
  type AnnotatedSchemaNode,
  type ParsedFile,
  type WrapperKind,
  createAnnotated,
  getChildren,
} from '../ir';
import { peelNullish } from '../parser/optionality';

/**
 * Simplify unions:
 *  - `T | null` becomes `v.nullable(T)`
 *  - `'a' | 'b'` becomes `v.picklist(['a', 'b'])`
 */
export function runUnionPass(parsedFile: ParsedFile): void {
  for (const declaration of parsedFile.declarations) transformNode(declaration.schema);
}

function transformNode(annotated: AnnotatedSchemaNode): void {
  const { inner, hasNull, hasUndefined } = peelNullish(annotated);
  if (hasNull || hasUndefined) {
    const wrapper: WrapperKind = hasNull ? 'nullable' : 'undefinedable';
    // `readonly` marks the property itself, so it stays on the outside
    const isReadonly = (action: { kind: string }) => action.kind === 'readonly';
    annotated.actions = inner.actions.filter(isReadonly);
    inner.actions = inner.actions.filter((action) => !isReadonly(action));
    if (annotated.metadata) delete inner.metadata;
    annotated.node = { kind: 'wrapper', wrapper, inner };
    if (hasNull && hasUndefined) {
      annotated.node = {
        kind: 'wrapper',
        wrapper: 'undefinedable',
        inner: createAnnotated(annotated.node),
      };
    }
  }

  for (const child of getChildren(annotated.node)) transformNode(child);

  if (annotated.node.kind === 'union') {
    const values = collapseLiterals(annotated.node.options);
    if (values) annotated.node = { kind: 'picklist', values };
  }
}

/** Return the values of a union made only of literals of the same primitive type. */
export function collapseLiterals(
  options: AnnotatedSchemaNode[],
): (string | number | bigint)[] | undefined {
  const values = new Set<string | number | bigint>();
  const types = new Set<string>();

  for (const { node, actions, metadata } of options) {
    if (actions.length > 0 || metadata || node.kind !== 'literal') return undefined;
    // Keep `Role.Admin` references readable instead of copying their values
    if (node.enumRef || typeof node.value === 'boolean') return undefined;
    values.add(node.value);
    types.add(typeof node.value);
  }
  return types.size === 1 && values.size > 1 ? [...values] : undefined;
}
