import path from 'node:path';
import type { Diagnostic } from '../core/types';

export function formatDiagnostic(diag: Diagnostic, cwd = process.cwd()): string {
  const tag = diag.level === 'error' ? 'ERROR' : 'WARN';
  const locParts: string[] = [];
  if (diag.file) {
    locParts.push(path.relative(cwd, diag.file) || diag.file);
    if (diag.line !== undefined) {
      locParts.push(String(diag.line));
      if (diag.column !== undefined) {
        locParts.push(String(diag.column));
      }
    }
  }
  const location = locParts.length > 0 ? ` (${locParts.join(':')})` : '';
  const sym = diag.symbol ? ` [${diag.symbol}]` : '';
  return `[${tag}] ${diag.code}${sym}${location}: ${diag.message}`;
}

export function reportEntryResult(params: {
  input: string;
  output: string;
  schemaCount: number;
  warnings: Diagnostic[];
  errors: Diagnostic[];
  durationMs: number;
  cwd?: string;
}): void {
  const cwd = params.cwd ?? process.cwd();
  const relIn = path.relative(cwd, params.input) || params.input;
  const relOut = path.relative(cwd, params.output) || params.output;

  for (const w of params.warnings) {
    console.warn(formatDiagnostic(w, cwd));
  }
  for (const e of params.errors) {
    console.error(formatDiagnostic(e, cwd));
  }

  const status = params.errors.length > 0 ? 'failed' : 'generated';
  console.log(
    `ts-to-valibot: ${status} ${params.schemaCount} schema(s) from ${relIn} -> ${relOut} (${params.durationMs}ms)`,
  );
}
