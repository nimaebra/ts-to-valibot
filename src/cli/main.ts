import { cac } from 'cac';
import { version } from '../../package.json';
import { runCli } from './commands';
import type { CliFlags } from './options';
import { reportError } from './reporter';

/** Parse `argv` (including the node and script paths) and return the exit code. */
export async function main(argv: string[]): Promise<number> {
  let exitCode = 0;
  const cli = cac('ts-to-valibot');

  cli
    .command('[input] [output]', 'Generate Valibot v1 schemas from TypeScript types')
    .option('--all', 'Include declarations that are not exported')
    .option('--config <nameOrPath>', 'Config file, or the name of an entry in the default one')
    .option('--import-style <style>', 'Valibot imports: namespace | named')
    .option('--object-mode <mode>', 'Object schemas: object | strictObject | looseObject')
    .option('--enum-strategy <strategy>', 'Enum schemas: enum | picklist')
    .option('--metadata <mode>', 'JSDoc metadata: none | actions | metadata')
    .option('--no-variant', 'Use v.union instead of v.variant for discriminated unions')
    .option('--keep-comments', 'Copy JSDoc comments to the generated schemas')
    .option('--skip-validation', 'Skip checking the schemas against the source types')
    .option('--strict', 'Fail on unsupported types, and write nothing when there are errors')
    .option('--check', 'Write nothing, and fail when a generated file is missing or outdated')
    .option('-w, --watch', 'Regenerate when an input file or its imports change')
    .option('--no-format', 'Skip formatting with Prettier')
    .option('--tsconfig <path>', 'Path to tsconfig.json')
    .action(async (input: string | undefined, output: string | undefined, flags: CliFlags) => {
      exitCode = await runCli(input, output, flags);
    });
  cli.help();
  cli.version(version);

  try {
    cli.parse(argv, { run: false });
    if (cli.options.help || cli.options.version) return 0;
    await cli.runMatchedCommand();
  } catch (error) {
    reportError(error);
    return 1;
  }
  return exitCode;
}
