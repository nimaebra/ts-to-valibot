import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseJSDoc } from '../../src/core/parser/parse-jsdoc';

function parseFirstPropertyJSDoc(source: string) {
  const sf = ts.createSourceFile('test.ts', source, ts.ScriptTarget.ES2022, true);
  const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
  const member = iface.members[0]!;
  return parseJSDoc(member, sf);
}

describe('parseJSDoc', () => {
  it('parses numeric tags and custom error messages', () => {
    const doc = parseFirstPropertyJSDoc(`
      interface Item {
        /**
         * @minimum 0 Must be non-negative
         * @maximum 100 "Too high"
         * @exclusiveMinimum -1
         * @exclusiveMaximum 101
         * @multipleOf 5
         * @integer Whole number only
         */
        score: number;
      }
    `);

    expect(doc.actions).toEqual([
      { kind: 'minValue', args: [0], message: 'Must be non-negative' },
      { kind: 'maxValue', args: [100], message: 'Too high' },
      { kind: 'gtValue', args: [-1] },
      { kind: 'ltValue', args: [101] },
      { kind: 'multipleOf', args: [5] },
      { kind: 'integer', message: 'Whole number only' },
    ]);
  });

  it('parses string length, pattern, and format tags', () => {
    const doc = parseFirstPropertyJSDoc(`
      interface User {
        /**
         * @minLength 3
         * @maxLength 32
         * @pattern /^[a-z0-9_]+$/i Invalid handle
         * @format email Bad email
         */
        handle: string;
      }
    `);

    expect(doc.actions).toEqual([
      { kind: 'minLength', args: [3] },
      { kind: 'maxLength', args: [32] },
      {
        kind: 'regex',
        args: [{ __regex: true, source: '^[a-z0-9_]+$', flags: 'i' }],
        message: 'Invalid handle',
      },
      { kind: 'email', message: 'Bad email' },
    ]);
  });

  it('maps OpenAPI date-time to isoTimestamp and isoDateTime to isoDateTime', () => {
    const d1 = parseFirstPropertyJSDoc(`
      interface A {
        /** @format date-time */
        ts: string;
      }
    `);
    expect(d1.actions).toEqual([{ kind: 'isoTimestamp' }]);

    const d2 = parseFirstPropertyJSDoc(`
      interface A {
        /** @format isoDateTime */
        dt: string;
      }
    `);
    expect(d2.actions).toEqual([{ kind: 'isoDateTime' }]);
  });

  it('parses multiple JSDoc tags on a single line without splitting emails', () => {
    const doc = parseFirstPropertyJSDoc(`
      interface Account {
        /** @minimum 0 @maximum 150 @integer */
        age: number;
      }
    `);

    expect(doc.actions).toEqual([
      { kind: 'minValue', args: [0] },
      { kind: 'maxValue', args: [150] },
      { kind: 'integer' },
    ]);

    const emailDoc = parseFirstPropertyJSDoc(`
      interface Account {
        /** @example jane@example.com @format email */
        email: string;
      }
    `);

    expect(emailDoc.actions).toEqual([{ kind: 'email' }]);
    expect(emailDoc.metadata).toEqual({ examples: ['jane@example.com'] });
  });

  it('parses collection tags, @default, @strict, and metadata tags', () => {
    const doc = parseFirstPropertyJSDoc(`
      interface Config {
        /**
         * List of tags for the resource
         * @title Resource Tags
         * @minItems 1
         * @maxItems 10
         * @uniqueItems Duplicate tag
         * @example ["alpha", "beta"]
         * @default ["general"]
         * @deprecated
         * @strict
         */
        tags?: string[];
      }
    `);

    expect(doc.actions).toEqual([
      { kind: 'minLength', args: [1] },
      { kind: 'maxLength', args: [10] },
      { kind: 'uniqueItems', message: 'Duplicate tag' },
    ]);
    expect(doc.metadata).toEqual({
      title: 'Resource Tags',
      description: 'List of tags for the resource',
      examples: [['alpha', 'beta']],
      deprecated: true,
    });
    expect(doc.hasDefault).toBe(true);
    expect(doc.defaultValue).toEqual(['general']);
    expect(doc.objectModeOverride).toBe('strictObject');
  });
});
