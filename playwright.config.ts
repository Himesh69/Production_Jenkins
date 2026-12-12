import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright CI Configuration
 * Used for both local development and CI (shard/merge pods)
 *
 * CI-specific settings are controlled via environment variables:
 * - WORKERS: number of workers per pod (default 1)
 * - REPORTER: reporter type (blob for shards, html+json for merge)
 * - CI: when set, enables CI mode
 */

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.WORKERS ? parseInt(process.env.WORKERS, 10) : 1,
  reporter: process.env.REPORTER || 'list',

  // Global timeout per test
  timeout: 120_000,

  // Expect timeout
  expect: {
    timeout: 10_000,
  },

  // Output directory for artifacts (under size-limited emptyDir)
  outputDir: process.env.CI ? 'test-results' : 'test-results-local',

  // Artifacts on failure only (saves disk space)
  video: process.env.CI ? 'retain-on-failure' : 'off',
  trace: process.env.CI ? 'retain-on-failure' : 'off',
  screenshot: process.env.CI ? 'only-on-failure' : 'off',

  // Projects - Chromium only per spec
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Use the bundled Chromium from the Playwright image
        channel: 'chromium',
      },
    },
  ],

  // Global setup/teardown (optional)
  // globalSetup: require.resolve('./global-setup'),
  // globalTeardown: require.resolve('./global-teardown'),

  // Test metadata
  metadata: {
    // Will be populated by CI
    buildNumber: process.env.BUILD_NUMBER,
    buildUrl: process.env.BUILD_URL,
    gitCommit: process.env.GIT_COMMIT,
  },
});