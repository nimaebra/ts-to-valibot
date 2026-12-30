import { describe, expect, it } from 'vitest';
import { createAnnotated } from '../../src/core/ir';
import { detectDiscriminator } from '../../src/core/passes/variant-pass';

describe('variant-pass', () => {
  it('detects preferred discriminator key "type"', () => {
    const a = createAnnotated({
      kind: 'object',
      mode: 'object',
      entries: [
        {
          name: 'id',
          optional: false,
          readonly: false,
          schema: createAnnotated({ kind: 'literal', value: 1 }),
        },
        {
          name: 'type',
          optional: false,
          readonly: false,
          schema: createAnnotated({ kind: 'literal', value: 'a' }),
        },
      ],
    });
    const b = createAnnotated({
      kind: 'object',
      mode: 'object',
      entries: [
        {
          name: 'id',
          optional: false,
          readonly: false,
          schema: createAnnotated({ kind: 'literal', value: 2 }),
        },
        {
          name: 'type',
          optional: false,
          readonly: false,
          schema: createAnnotated({ kind: 'literal', value: 'b' }),
        },
      ],
    });

    expect(detectDiscriminator([a, b], new Map())).toBe('type');
  });

  it('returns undefined when discriminator values collide', () => {
    const a = createAnnotated({
      kind: 'object',
      mode: 'object',
      entries: [
        {
          name: 'kind',
          optional: false,
          readonly: false,
          schema: createAnnotated({ kind: 'literal', value: 'same' }),
        },
      ],
    });
    const b = createAnnotated({
      kind: 'object',
      mode: 'object',
      entries: [
        {
          name: 'kind',
          optional: false,
          readonly: false,
          schema: createAnnotated({ kind: 'literal', value: 'same' }),
        },
      ],
    });

    expect(detectDiscriminator([a, b], new Map())).toBeUndefined();
  });

  it('returns undefined when a branch has top-level pipe metadata', () => {
    const a = createAnnotated(
      {
        kind: 'object',
        mode: 'object',
        entries: [
          {
            name: 'kind',
            optional: false,
            readonly: false,
            schema: createAnnotated({ kind: 'literal', value: 'a' }),
          },
        ],
      },
      { metadata: { title: 'Branch A' } },
    );
    const b = createAnnotated({
      kind: 'object',
      mode: 'object',
      entries: [
        {
          name: 'kind',
          optional: false,
          readonly: false,
          schema: createAnnotated({ kind: 'literal', value: 'b' }),
        },
      ],
    });

    expect(detectDiscriminator([a, b], new Map())).toBeUndefined();
  });
});
