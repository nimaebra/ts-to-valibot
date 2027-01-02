/**
 * Format code with the project's Prettier configuration, including `.editorconfig`.
 * The code is returned unchanged when Prettier is not installed, and when it fails.
 */
export async function formatWithPrettier(
  code: string,
  filePath?: string,
  onError?: (error: unknown) => void,
): Promise<string> {
  const prettier = await import('prettier').catch(() => undefined);
  if (!prettier) return code;

  try {
    const config = filePath ? await prettier.resolveConfig(filePath, { editorconfig: true }) : null;
    return await prettier.format(code, {
      ...config,
      parser: 'typescript',
      ...(filePath ? { filepath: filePath } : {}),
    });
  } catch (error) {
    onError?.(error);
    return code;
  }
}
