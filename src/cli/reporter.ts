import path from 'node:path';
import type { Diagnostic } from '../core/types';

export function formatDiagnostic(diagnostic: Diagnostic, cwd = process.cwd()): string {
  const { level, code, message, file, line, column, symbol } = diagnostic;
  const tag = level === 'error' ? 'ERROR' : 'WARN';
  const name = symbol ? ` [${symbol}]` : '';
  const location = file
    ? ` (${[path.relative(cwd, file), line, column].filter((part) => part !== undefined).join(':')})`
    : '';
  return `[${tag}] ${code}${name}${location}: ${message}`;
}

export function reportError(error: unknown): void {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
}

export interface EntryReport {
  input: string;
  output: string;
  schemaCount: number;
  warnings: Diagnostic[];
  errors: Diagnostic[];
  durationMs: number;
  isWritten: boolean;
  /** Files that don't match the source; only set with `--check` */
  outdatedFiles?: string[];
  cwd: string;
}

export function reportEntryResult(report: EntryReport): void {
  const { cwd, errors, warnings } = report;
  for (const warning of warnings) console.warn(formatDiagnostic(warning, cwd));
  for (const error of errors) console.error(formatDiagnostic(error, cwd));

  const input = path.relative(cwd, report.input);
  const output = path.relative(cwd, report.output);
  if (!report.isWritten) {
    console.error(
      `ts-to-valibot: ${input} has ${errors.length} error(s), so ${output} was not ${report.outdatedFiles ? 'checked' : 'written'}`,
    );
    return;
  }
  if (report.outdatedFiles) {
    for (const file of report.outdatedFiles) {
      console.error(
        `ts-to-valibot: ${path.relative(cwd, file)} is missing or outdated. Generate it again without --check`,
      );
    }
    if (report.outdatedFiles.length === 0) {
      console.log(`ts-to-valibot: ${output} is up to date (${report.durationMs}ms)`);
    }
    return;
  }
  const suffix = errors.length > 0 ? ` with ${errors.length} error(s)` : '';
  console.log(
    `ts-to-valibot: generated ${report.schemaCount} schema(s) from ${input} -> ${output}${suffix} (${report.durationMs}ms)`,
  );
}
