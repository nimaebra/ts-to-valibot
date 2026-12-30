import {
  type AnnotatedSchemaNode,
  type DefaultValue,
  type WrapperKind,
  createAnnotated,
  isPrimitive,
} from '../ir';

export interface OptionalityOptions {
  isOptional: boolean;
  exactOptionalPropertyTypes: boolean;
  defaultValue?: DefaultValue;
}

/** Express a property's `?`, `null`, `undefined`, and `@default` as Valibot wrappers. */
export function wrapOptionality(
  schema: AnnotatedSchemaNode,
  options: OptionalityOptions,
): AnnotatedSchemaNode {
  const { inner, hasNull, hasUndefined } = peelNullish(schema);
  const { defaultValue } = options;
  const isExact = options.isOptional && options.exactOptionalPropertyTypes && !hasUndefined;

  if (!defaultValue && !options.isOptional && !hasNull && !hasUndefined) return schema;

  // Metadata belongs on the outermost schema, where JSON Schema converters look for it
  const { metadata, ...core } = inner;
  const extras = metadata ? { metadata } : {};
  const wrap = (wrapper: WrapperKind, target: AnnotatedSchemaNode) =>
    createAnnotated(
      {
        kind: 'wrapper',
        wrapper,
        inner: target,
        ...(defaultValue ? { default: defaultValue } : {}),
      },
      extras,
    );
  const nullable = () =>
    hasNull ? createAnnotated({ kind: 'wrapper', wrapper: 'nullable', inner: core }) : core;

  if (defaultValue || isExact) return wrap(isExact ? 'exactOptional' : 'optional', nullable());
  if (options.isOptional) return wrap(hasNull ? 'nullish' : 'optional', core);
  return hasUndefined ? wrap('undefinedable', nullable()) : wrap('nullable', core);
}

/** Split `T | null | undefined` into `T` and flags, moving pipe actions onto `T`. */
export function peelNullish(schema: AnnotatedSchemaNode): {
  inner: AnnotatedSchemaNode;
  hasNull: boolean;
  hasUndefined: boolean;
} {
  const none = { inner: schema, hasNull: false, hasUndefined: false };
  if (schema.node.kind !== 'union') return none;

  const { options } = schema.node;
  const hasNull = options.some((option) => isPrimitive(option, 'null'));
  const hasUndefined = options.some((option) => isPrimitive(option, 'undefined'));
  const rest = options.filter(
    (option) => !isPrimitive(option, 'null') && !isPrimitive(option, 'undefined'),
  );
  if ((!hasNull && !hasUndefined) || rest.length === 0) return none;

  const inner =
    rest.length === 1 ? { ...rest[0]! } : createAnnotated({ kind: 'union', options: rest });
  inner.actions = [...inner.actions, ...schema.actions];
  if (schema.metadata) inner.metadata = { ...inner.metadata, ...schema.metadata };
  return { inner, hasNull, hasUndefined };
}
