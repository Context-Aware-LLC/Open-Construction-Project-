import { defineConfig, devices } from '@playwright/test';

// Needs the local Supabase stack (`pnpm db:start`) and a built desk
// (`pnpm desk:build`).
export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:3000',
    // The browser is nowhere near the business, which is in Los Angeles.
    timezoneId: 'Asia/Tokyo',
    trace: 'retain-on-failure',
  },
  webServer: { command: 'node ../../apps/web/serve.mjs', url: 'http://127.0.0.1:3000/desk/', reuseExistingServer: !process.env.CI },
});
