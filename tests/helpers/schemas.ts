import ts from 'typescript';
import * as v from 'valibot';
import { expect } from 'vitest';
import { generate } from '../../src/core/generate';
import type { GenerateOptions, GenerateResult } from '../../src/core/types';

type Module = Record<string, unknown>;

/** Compile TypeScript to JavaScript and run it with the given modules. */
export function evaluateModule(code: string, modules: Record<string, Module> = {}): Module {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const requireModule = (specifier: string): Module => {
    if (specifier === 'valibot') return v;
    const module = modules[specifier];
    if (!module) throw new Error(`Unexpected runtime import: ${specifier}`);
    return module;
  };
  const exports: Module = {};
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
  new Function('require', 'exports', outputText)(requireModule, exports);
  return exports;
}

/** Run generated code against the real Valibot. The source file is importable as `./models`. */
export function loadGeneratedSchemas(
  code: string,
  sourceText = '',
): Record<string, v.GenericSchema> {
  const modules = { './models': evaluateModule(sourceText) };
  return evaluateModule(code, modules) as Record<string, v.GenericSchema>;
}

export interface GeneratedModule {
  code: string;
  schemas: Record<string, v.GenericSchema>;
  result: GenerateResult;
  /** Codes of all warnings, in order */
  warnings: string[];
}

/** Generate schemas, check them against the source types, and load them. */
export function generateModule(
  sourceText: string,
  options: Partial<GenerateOptions> = {},
): GeneratedModule {
  const result = generate({ sourceText, ...options });
  expect(result.errors).toEqual([]);
  const code = result.getValibotSchemasFile('./models');
  return {
    code,
    schemas: loadGeneratedSchemas(code, sourceText),
    result,
    warnings: result.warnings.map(({ code: warningCode }) => warningCode),
  };
}

export function accepts(schema: v.GenericSchema | undefined, input: unknown): boolean {
  if (!schema) throw new Error('The schema was not generated');
  return v.safeParse(schema, input).success;
}
