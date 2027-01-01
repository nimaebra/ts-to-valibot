import { defineConfig } from 'ts-to-valibot';

export default defineConfig([
  { name: 'models', input: 'models.ts', output: 'models.valibot.ts' },
  { name: 'orders', input: 'orders.ts', output: 'orders.valibot.ts', importStyle: 'named' },
  { input: 'events.ts', output: 'events.valibot.ts' },
]);
