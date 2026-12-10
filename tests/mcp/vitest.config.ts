import { defineConfig } from 'vitest/config';

// Needs the local Supabase stack with its edge runtime: `pnpm db:start`.
export default defineConfig({
  test: {
    include: ['tests/mcp/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
