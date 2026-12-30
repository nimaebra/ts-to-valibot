import type ts from 'typescript';
import type { Diagnostic } from './types';

export interface NodeLocation {
  file?: string | undefined;
  line?: number | undefined;
  column?: number | undefined;
}

export function getNodeLocation(
  node: ts.Node | undefined,
  sourceFile?: ts.SourceFile,
): NodeLocation {
  if (!node || !sourceFile) {
    return sourceFile ? { file: sourceFile.fileName } : {};
  }
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return {
    file: sourceFile.fileName,
    line: line + 1,
    column: character + 1,
  };
}

export function createDiagnostic(
  level: 'error' | 'warning',
  code: string,
  message: string,
  location?: NodeLocation,
  symbol?: string,
): Diagnostic {
  return {
    level,
    code,
    message,
    ...(location?.file !== undefined ? { file: location.file } : {}),
    ...(location?.line !== undefined ? { line: location.line } : {}),
    ...(location?.column !== undefined ? { column: location.column } : {}),
    ...(symbol !== undefined ? { symbol } : {}),
  };
}
