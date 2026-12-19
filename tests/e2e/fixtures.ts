import { appendFileSync } from 'node:fs';
import { test as base, type BrowserContext } from '@playwright/test';

export { expect } from '@playwright/test';
export type { Browser, BrowserContext, Page } from '@playwright/test';

/**
 * Writes what every browser in a test says (console, page errors, failed
 * requests, closed sockets) to browser.log in the test's results folder, which
 * run.ts keeps under /tmp. Each context is tagged ctx0, ctx1… in creation order.
 */
export const test = base.extend<{ browserLog: void }>({
  browserLog: [
    async ({ browser }, use, testInfo) => {
      const file = testInfo.outputPath('browser.log');
      const started = Date.now();
      const write = (tag: string, line: string) =>
        appendFileSync(file, `+${String(Date.now() - started).padStart(6)}ms ${tag} ${line}\n`);
      const watch = (context: BrowserContext, tag: string) => {
        context.on('console', (message) => write(tag, `console.${message.type()}: ${message.text()}`));
        context.on('weberror', (error) => write(tag, `pageerror: ${error.error().stack ?? error.error().message}`));
        context.on('requestfailed', (request) =>
          write(tag, `requestfailed: ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ''}`),
        );
        context.on('page', (page) => {
          write(tag, 'page opened');
          page.on('crash', () => write(tag, 'page crashed'));
          page.on('close', () => write(tag, 'page closed'));
          page.on('websocket', (socket) => {
            write(tag, `websocket open ${socket.url()}`);
            socket.on('socketerror', (error) => write(tag, `websocket error ${error}`));
            socket.on('close', () => write(tag, 'websocket closed'));
          });
        });
      };
      let count = 0;
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (...args) => {
        const context = await newContext(...args);
        watch(context, `ctx${count++}`);
        return context;
      };
      try {
        await use();
      } finally {
        browser.newContext = newContext;
        write(
          'test',
          `ended: ${testInfo.status}${testInfo.error?.message ? ` — ${testInfo.error.message.split('\n')[0]}` : ''}`,
        );
      }
    },
    { auto: true },
  ],
});
