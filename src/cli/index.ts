#!/usr/bin/env node
import { cac } from 'cac';
import { type CliFlags, runCli } from './commands';

const cli = cac('ts-to-valibot');

cli
  .command('[input] [output]', 'Generate Valibot v1 schemas from TypeScript types')
  .option('--all', 'Include non-exported top-level declarations')
  .option('--config <nameOrPath>', 'Config file path or named entry in ts-to-valibot.config.*')
  .option('--import-style <style>', 'Valibot import style: namespace | named', {
    default: undefined,
  })
  .option('--object-mode <mode>', 'Object wrapper: object | strictObject | looseObject', {
    default: undefined,
  })
  .option('--enum-strategy <strategy>', 'Enum strategy: enum | picklist', {
    default: undefined,
  })
  .option('--metadata <mode>', 'Metadata output: none | actions | metadata', {
    default: undefined,
  })
  .option('--no-variant', 'Disable automatic v.variant discriminated union promotion')
  .option('--keep-comments', 'Preserve JSDoc comments above generated schemas')
  .option('--skip-validation', 'Skip in-memory TypeScript type-equivalence validation')
  .option('--strict', 'Fail with non-zero exit code on unsupported constructs or errors')
  .option('-w, --watch', 'Watch input files and regenerate on changes')
  .option('--no-format', 'Skip Prettier formatting')
  .option('--tsconfig <path>', 'Path to tsconfig.json')
  .action(async (input: string | undefined, output: string | undefined, flags: CliFlags) => {
    const exitCode = await runCli(input, output, flags);
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  });

cli.help();
cli.version('0.1.0');

cli.parse();
