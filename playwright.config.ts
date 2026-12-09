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
    // Full Chromium, not the headless shell, which lacks the tab focus and
    // visibility the receipts depend on. CHROME_PATH can name another build.
    channel: 'chromium',
    launchOptions: { executablePath: process.env.CHROME_PATH || undefined },
  },
});
