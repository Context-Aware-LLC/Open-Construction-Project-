import { defineConfig } from 'vitest/config';

// Needs the local Supabase stack: `pnpm db:start && pnpm db:reset`.
export default defineConfig({
  test: {
    include: ['tests/db/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One pool of connections shared by every file; files run one at a time.
    fileParallelism: false,
  },
});
