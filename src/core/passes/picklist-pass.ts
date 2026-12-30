import type { AnnotatedSchemaNode, ParsedFile } from '../ir';

/**
 * Collapse homogeneous literal unions (`'a' | 'b' | 'c'`, `1 | 2 | 3`, `1n | 2n`)
 * into `picklist` nodes for cleaner, faster Valibot v1 output.
 */
export function runPicklistPass(parsedFile: ParsedFile): void {
  for (const decl of parsedFile.declarations) {
    transformNode(decl.schema);
  }
}

function transformNode(annotated: AnnotatedSchemaNode): void {
  const n = annotated.node;

  switch (n.kind) {
    case 'union': {
      for (const opt of n.options) transformNode(opt);
      const values = tryCollapsePicklist(n.options);
      if (values) {
        annotated.node = { kind: 'picklist', values };
      }
      break;
    }
    case 'variant':
    case 'intersection':
      for (const opt of n.options) transformNode(opt);
      break;
    case 'object':
      for (const entry of n.entries) transformNode(entry.schema);
      if (n.rest) transformNode(n.rest);
      break;
    case 'array':
      transformNode(n.item);
      break;
    case 'tuple':
      for (const item of n.items) transformNode(item);
      if (n.rest) transformNode(n.rest);
      break;
    case 'record':
      transformNode(n.key);
      transformNode(n.value);
      break;
    case 'set':
      transformNode(n.value);
      break;
    case 'map':
      transformNode(n.key);
      transformNode(n.value);
      break;
    case 'wrapper':
      transformNode(n.inner);
      break;
    case 'utility':
      transformNode(n.target);
      break;
    default:
      break;
  }
}

export function tryCollapsePicklist(
  options: AnnotatedSchemaNode[],
): Array<string | number | bigint> | undefined {
  if (options.length < 2) return undefined;

  let valueType: 'string' | 'number' | 'bigint' | undefined;
  const values: Array<string | number | bigint> = [];
  const seen = new Set<string | number | bigint>();

  for (const opt of options) {
    if (opt.actions.length > 0 || opt.metadata) return undefined;
    if (opt.node.kind !== 'literal') return undefined;
    if (opt.node.enumRef) return undefined; // preserve explicit `Role.Admin` enum references

    const val = opt.node.value;
    if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'bigint') {
      return undefined;
    }
    const t = typeof val as 'string' | 'number' | 'bigint';

    if (valueType === undefined) {
      valueType = t;
    } else if (valueType !== t) {
      return undefined;
    }

    if (!seen.has(val)) {
      seen.add(val);
      values.push(val);
    }
  }

  return values.length >= 2 ? values : undefined;
}
