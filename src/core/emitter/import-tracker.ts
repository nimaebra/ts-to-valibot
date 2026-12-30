import type { ImportStyle } from '../types';

const RESERVED_EXPORT_MAP: Record<string, string> = {
  enum: 'enum_',
  null: 'null_',
  undefined: 'undefined_',
  void: 'void_',
  function: 'function_',
};

/**
 * Tracks all Valibot v1 runtime functions and types used during emission.
 * Supports:
 *  - `namespace`: `import * as v from 'valibot'` and calls `v.object(...)`
 *  - `named`: minimal sorted tree-shakeable imports with automatic keyword
 *    mapping (`enum_`, `null_`, `undefined_`, `void_`, `function_`) and collision avoidance.
 */
export class ImportTracker {
  private readonly style: ImportStyle;
  private readonly reservedNames: Set<string>;
  private readonly valueImports = new Map<string, string>(); // exportName -> localName
  private readonly typeImports = new Map<string, string>(); // exportName -> localName
  private readonly usedLocalNames = new Set<string>();

  constructor(style: ImportStyle, reservedLocalNames: Iterable<string> = []) {
    this.style = style;
    this.reservedNames = new Set(reservedLocalNames);
    for (const name of this.reservedNames) {
      this.usedLocalNames.add(name);
    }
  }

  /**
   * Register a Valibot runtime function call and return the emitted callee identifier.
   */
  use(name: string): string {
    if (this.style === 'namespace') {
      return `v.${name}`;
    }

    const exportName = RESERVED_EXPORT_MAP[name] ?? name;
    const existing = this.valueImports.get(exportName);
    if (existing) return existing;

    const localName = this.allocateLocalName(exportName);
    this.valueImports.set(exportName, localName);
    return localName;
  }

  /**
   * Register a Valibot type reference (e.g. `GenericSchema`) and return the emitted identifier.
   */
  useType(name: string): string {
    if (this.style === 'namespace') {
      return `v.${name}`;
    }

    const existing = this.typeImports.get(name);
    if (existing) return existing;

    const localName = this.allocateLocalName(name);
    this.typeImports.set(name, localName);
    return localName;
  }

  private allocateLocalName(exportName: string): string {
    if (!this.usedLocalNames.has(exportName)) {
      this.usedLocalNames.add(exportName);
      return exportName;
    }
    const base = `v${exportName.charAt(0).toUpperCase()}${exportName.slice(1)}`;
    let candidate = base;
    let counter = 2;
    while (this.usedLocalNames.has(candidate)) {
      candidate = `${base}${counter++}`;
    }
    this.usedLocalNames.add(candidate);
    return candidate;
  }

  /**
   * Return the import statement for Valibot, or empty string if nothing was used.
   */
  renderImport(): string {
    if (this.style === 'namespace') {
      return "import * as v from 'valibot';";
    }

    const specifiers: string[] = [];
    for (const [exp, loc] of this.valueImports.entries()) {
      specifiers.push(exp === loc ? exp : `${exp} as ${loc}`);
    }
    for (const [exp, loc] of this.typeImports.entries()) {
      specifiers.push(exp === loc ? `type ${exp}` : `type ${exp} as ${loc}`);
    }

    if (specifiers.length === 0) return '';

    specifiers.sort((a, b) => {
      const aKey = a.replace(/^type /, '');
      const bKey = b.replace(/^type /, '');
      return aKey.localeCompare(bKey);
    });

    const singleLine = `import { ${specifiers.join(', ')} } from 'valibot';`;
    if (singleLine.length <= 100) {
      return singleLine;
    }
    return `import {\n  ${specifiers.join(',\n  ')},\n} from 'valibot';`;
  }
}
