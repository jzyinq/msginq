import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  timeout: 60_000,
  outputDir: process.env.E2E_OUTPUT_DIR,
  reporter: 'line',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    headless: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    launchOptions: { executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' },
  },
});
