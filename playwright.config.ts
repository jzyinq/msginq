import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  timeout: 60_000,
  outputDir: process.env.E2E_OUTPUT_DIR,
  // The JSON report and the failure artifacts land in the run's log folder
  // (see run.ts); passing tests keep only their browser.log.
  reporter: process.env.E2E_LOG_DIR
    ? [['line'], ['json', { outputFile: `${process.env.E2E_LOG_DIR}/report.json` }]]
    : 'line',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    // Full Chromium, not the headless shell, which lacks the tab focus and
    // visibility the receipts depend on. CHROME_PATH can name another build.
    channel: 'chromium',
    launchOptions: { executablePath: process.env.CHROME_PATH || undefined },
  },
});
