/**
 * Regenerate `examples/*.valibot.ts` with the built CLI and copy the first example to the README.
 * With `--check`, change nothing and fail when a file is out of date.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const isCheck = process.argv.includes('--check');
const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

const files = [
  'README.md',
  'examples/models.valibot.ts',
  'examples/orders.valibot.ts',
  'examples/events.valibot.ts',
];
const before = files.map((file) => {
  try {
    return read(file);
  } catch {
    return '';
  }
});

execFileSync(process.execPath, ['../dist/cli.js', '--strict'], {
  cwd: 'examples',
  stdio: 'inherit',
});

/** Replace the code block that follows `<!-- file -->` with the content of the file. */
function embedFile(markdown: string, file: string): string {
  const pattern = new RegExp(`(<!-- ${file} -->\\n+\`\`\`ts\\n)[\\s\\S]*?(\`\`\`)`);
  if (!pattern.test(markdown)) throw new Error(`README.md has no code block for ${file}`);
  return markdown.replace(pattern, (_match, start: string, end: string) => {
    return `${start}${read(file)}${end}`;
  });
}
const readme = ['examples/models.ts', 'examples/models.valibot.ts'].reduce(
  embedFile,
  read('README.md'),
);
writeFileSync('README.md', readme);

const outdated = files.filter((file, index) => read(file) !== before[index]);
if (isCheck && outdated.length > 0) {
  for (const [index, file] of files.entries()) writeFileSync(file, before[index]!);
  console.error(`Out of date: ${outdated.join(', ')}. Run \`pnpm examples\`.`);
  process.exitCode = 1;
}
