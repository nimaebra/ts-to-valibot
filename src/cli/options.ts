import type {
  ConfigEntry,
  EnumStrategy,
  ImportStyle,
  MetadataMode,
  ObjectMode,
  UnsupportedFallback,
  ValidationMode,
} from '../core/types';

export interface CliFlags {
  all?: boolean;
  config?: string;
  importStyle?: string;
  objectMode?: string;
  enumStrategy?: string;
  metadata?: string;
  /** `true` unless `--no-variant` is passed */
  variant?: boolean;
  keepComments?: boolean;
  skipValidation?: boolean;
  strict?: boolean;
  watch?: boolean;
  check?: boolean;
  /** `true` unless `--no-format` is passed */
  format?: boolean;
  tsconfig?: string;
}

/** Merge command-line flags over a config entry, and reject values that don't exist. */
export function resolveOptions(entry: ConfigEntry, flags: CliFlags) {
  return {
    ...entry,
    tsconfigPath: flags.tsconfig ?? entry.tsconfigPath,
    includeNonExported: flags.all ?? entry.includeNonExported,
    keepComments: flags.keepComments ?? entry.keepComments,
    skipValidation: flags.skipValidation ?? entry.skipValidation,
    // These flags can only turn a feature off; otherwise the config decides
    useVariant: flags.variant === false ? false : entry.useVariant,
    format: flags.format === false ? false : (entry.format ?? true),
    importStyle: pick<ImportStyle>('import style', flags.importStyle ?? entry.importStyle, [
      'namespace',
      'named',
    ]),
    objectMode: pick<ObjectMode>('object mode', flags.objectMode ?? entry.objectMode, [
      'object',
      'strictObject',
      'looseObject',
    ]),
    enumStrategy: pick<EnumStrategy>('enum strategy', flags.enumStrategy ?? entry.enumStrategy, [
      'enum',
      'picklist',
    ]),
    metadataMode: pick<MetadataMode>('metadata mode', flags.metadata ?? entry.metadataMode, [
      'none',
      'actions',
      'metadata',
    ]),
    validationMode: pick<ValidationMode>('validation mode', entry.validationMode, [
      'assignable',
      'strict',
    ]),
    unsupportedFallback: pick<UnsupportedFallback>(
      'unsupported fallback',
      flags.strict ? 'error' : entry.unsupportedFallback,
      ['any', 'unknown', 'error'],
    ),
  };
}

function pick<T extends string>(
  label: string,
  value: string | undefined,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined) return undefined;
  const match = allowed.find((candidate) => candidate === value);
  if (!match) {
    throw new Error(`Unknown ${label} "${value}". Use one of: ${allowed.join(', ')}.`);
  }
  return match;
}
