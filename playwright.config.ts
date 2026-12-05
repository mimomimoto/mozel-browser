import { defineConfig } from '@playwright/test';

// End-to-end tests drive the real Electron app (see e2e/). They need a built dist/ first.
// globalSetup gives the run a temp folder of its own (TMPDIR for the runner, its workers and the apps they start) and
// removes it when the run ends, passed, failed or stopped: scripts/test-tmp.mjs.
export default defineConfig({
  testDir: './e2e',
  globalSetup: './scripts/test-tmp.mjs',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
});
