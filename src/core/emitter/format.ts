/**
 * Optional async Prettier formatting used by the CLI (keeps `generate()` synchronous).
 * Falls back gracefully to the built-in formatted output if Prettier is not installed.
 */
export async function formatWithPrettier(code: string, filePath?: string): Promise<string> {
  try {
    const prettier = await import('prettier');
    const resolvedConfig = filePath
      ? await prettier.resolveConfig(filePath).catch(() => null)
      : null;
    return await prettier.format(code, {
      ...resolvedConfig,
      parser: 'typescript',
      ...(filePath ? { filepath: filePath } : {}),
    });
  } catch {
    return code;
  }
}
