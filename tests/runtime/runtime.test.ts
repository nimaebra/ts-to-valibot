import { toJsonSchema } from '@valibot/to-json-schema';
import ts from 'typescript';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { generate } from '../../src/core/generate';

/**
 * Compile generated TS schema code to JS and evaluate it against real Valibot v1.
 */
function loadGeneratedSchemas(schemaCode: string): Record<string, v.GenericSchema> {
  // Strip type-only imports and transpile TS -> CJS
  const transpiled = ts.transpileModule(schemaCode, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const exportsObj: Record<string, any> = {};
  const fakeRequire = (spec: string) => {
    if (spec === 'valibot') return v;
    throw new Error(`Unexpected runtime require: ${spec}`);
  };

  const fn = new Function('require', 'exports', transpiled);
  fn(fakeRequire, exportsObj);
  return exportsObj;
}

describe('runtime validation with Valibot v1', () => {
  it('enforces JSDoc constraints, @uniqueItems, @default, and @strict', () => {
    const sourceText = `
      /**
       * Registered account
       * @title Account
       * @strict
       */
      export interface Account {
        /** @format email */
        email: string;
        /** @minimum 0 @maximum 150 @integer */
        age: number;
        /** @exclusiveMinimum 0 */
        balance: number;
        /** @uniqueItems Duplicate role */
        roles: string[];
        /** @default "active" */
        status?: 'active' | 'inactive';
        /** @deprecated */
        oldId?: string;
      }
    `;

    const res = generate({
      sourceText,
      metadataMode: 'metadata',
      skipValidation: true,
    });
    expect(res.errors).toEqual([]);

    const schemas = loadGeneratedSchemas(res.getValibotSchemasFile('./models'));
    const accountSchema = schemas.accountSchema!;

    // Valid input with default
    const ok = v.safeParse(accountSchema, {
      email: 'alice@example.com',
      age: 30,
      balance: 10.5,
      roles: ['admin', 'editor'],
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect((ok.output as any).status).toBe('active');
    }

    // Reject invalid email
    expect(
      v.safeParse(accountSchema, {
        email: 'not-an-email',
        age: 30,
        balance: 10,
        roles: [],
      }).success,
    ).toBe(false);

    // Reject non-integer age
    expect(
      v.safeParse(accountSchema, {
        email: 'alice@example.com',
        age: 30.5,
        balance: 10,
        roles: [],
      }).success,
    ).toBe(false);

    // Reject exclusiveMinimum violation (0)
    expect(
      v.safeParse(accountSchema, {
        email: 'alice@example.com',
        age: 30,
        balance: 0,
        roles: [],
      }).success,
    ).toBe(false);

    // Reject duplicate roles (@uniqueItems)
    expect(
      v.safeParse(accountSchema, {
        email: 'alice@example.com',
        age: 30,
        balance: 5,
        roles: ['admin', 'admin'],
      }).success,
    ).toBe(false);

    // Reject unknown key (@strict)
    expect(
      v.safeParse(accountSchema, {
        email: 'alice@example.com',
        age: 30,
        balance: 5,
        roles: ['admin'],
        extra: true,
      }).success,
    ).toBe(false);

    // Verify @valibot/to-json-schema compatibility
    const jsonSchema = toJsonSchema(accountSchema, { errorMode: 'ignore' });
    expect(jsonSchema.title).toBe('Account');
    expect(jsonSchema.description).toBe('Registered account');
    expect((jsonSchema as any).properties.oldId.deprecated).toBe(true);
  });

  it('validates v.variant discriminated unions and v.lazy recursive trees', () => {
    const sourceText = `
      export type Shape =
        | { kind: 'circle'; radius: number }
        | { kind: 'rect'; width: number; height: number };

      export interface TreeNode {
        value: string;
        children: TreeNode[];
      }
    `;

    const res = generate({ sourceText, skipValidation: true });
    const code = res.getValibotSchemasFile('./models');
    expect(code).toContain("v.variant('kind'");
    expect(code).toContain('v.lazy(() => treeNodeSchema)');

    const schemas = loadGeneratedSchemas(code);

    expect(v.safeParse(schemas.shapeSchema!, { kind: 'circle', radius: 5 }).success).toBe(true);
    expect(v.safeParse(schemas.shapeSchema!, { kind: 'rect', width: 2, height: 3 }).success).toBe(
      true,
    );
    expect(v.safeParse(schemas.shapeSchema!, { kind: 'triangle', base: 4 }).success).toBe(false);

    const tree = {
      value: 'root',
      children: [{ value: 'child1', children: [{ value: 'leaf', children: [] }] }],
    };
    expect(v.safeParse(schemas.treeNodeSchema!, tree).success).toBe(true);
    expect(
      v.safeParse(schemas.treeNodeSchema!, {
        value: 'root',
        children: [{ value: 123, children: [] }],
      }).success,
    ).toBe(false);
  });

  it('works with named imports mode at runtime', () => {
    const sourceText = `
      export interface Simple {
        name: string;
        nothing: null;
      }
    `;

    const res = generate({ sourceText, importStyle: 'named', skipValidation: true });
    const code = res.getValibotSchemasFile('./models');
    expect(code).toContain("import { null_, object, string } from 'valibot';");

    const schemas = loadGeneratedSchemas(code);
    expect(v.safeParse(schemas.simpleSchema!, { name: 'ok', nothing: null }).success).toBe(true);
  });
});
