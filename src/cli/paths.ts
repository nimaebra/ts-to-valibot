import path from 'node:path';
import ts from 'typescript';
import { loadProjectOptions } from '../core/program';

/** True when the project resolves modules like Node.js, which requires file extensions. */
export function usesNodeResolution(filePath: string, tsconfigPath?: string): boolean {
  const { module, moduleResolution } = loadProjectOptions(filePath, tsconfigPath);
  if (moduleResolution !== undefined) {
    return (
      moduleResolution === ts.ModuleResolutionKind.Node16 ||
      moduleResolution === ts.ModuleResolutionKind.NodeNext
    );
  }
  return module !== undefined && module >= ts.ModuleKind.Node16 && module <= ts.ModuleKind.NodeNext;
}

/** Build the specifier that `fromFile` needs to import `toFile`. */
export function getImportSpecifier(
  fromFile: string,
  toFile: string,
  explicitExtensions: boolean,
): string {
  const relative = toPosix(path.relative(path.dirname(fromFile), toFile));
  const specifier = relative.replace(
    /(?:\.d)?\.([cm]?)tsx?$/,
    // `.mts` and `.cts` files are never found without their extension
    (_match, kind: string) => (explicitExtensions || kind ? `.${kind}js` : ''),
  );
  return specifier.startsWith('.') ? specifier : `./${specifier}`;
}

/** Reduce a path to a key that is equal for `./user`, `./user.js`, and `./user.ts`. */
export function getModuleKey(filePath: string): string {
  return toPosix(filePath)
    .replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '')
    .replace(/\/index$/, '');
}

function toPosix(filePath: string): string {
  return filePath.replaceAll('\\', '/');
}
