import { test, expect } from '@playwright/test';
import { openRoom } from './helpers';

// A 1×1 PNG.
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==', 'base64');

test('image links load only when the reader asks', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const requested: string[] = [];
  let stage = 'setup';
  try {
    for (const context of contexts) {
      await context.route('https://images.example.test/**', async (route) => {
        requested.push(route.request().url());
        if (route.request().url().endsWith('/missing.png')) await route.fulfill({ status: 404 });
        else await route.fulfill({ contentType: 'image/png', body: pixel });
      });
    }
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await guest.goto(await openRoom(host, baseURL!, 'Image opener'));
    await expect(guest.getByText('Image opener')).toBeVisible({ timeout: 30000 });
    stage = 'send image links';
    await host.getByLabel('Message', { exact: true }).fill('see https://images.example.test/cat.png and https://images.example.test/missing.png');
    await host.getByRole('button', { name: 'Send message' }).click();
    const message = guest.locator('article').filter({ hasText: 'see https://images.example.test/cat.png' });
    await expect(message.getByText('Image from images.example.test')).toHaveCount(2, { timeout: 30000 });
    await expect(message.getByText('Loading shows your IP address to images.example.test.').first()).toBeVisible();
    await expect(message.locator('img')).toHaveCount(0);
    expect(requested).toEqual([]);
    stage = 'load one image';
    await message.getByRole('button', { name: 'Load image' }).first().click();
    const image = message.getByRole('img', { name: 'Image from images.example.test' });
    await expect(image).toBeVisible();
    expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
    await expect(message.getByRole('button', { name: 'Load image' })).toHaveCount(1);
    expect(requested).toEqual(['https://images.example.test/cat.png']);
    stage = 'failed image';
    await message.getByRole('button', { name: 'Load image' }).click();
    await expect(message.getByText("Couldn't load the image from images.example.test.")).toBeVisible();
    stage = 'author also loads on request';
    const own = host.locator('article').filter({ hasText: 'see https://images.example.test/cat.png' });
    await expect(own.getByRole('button', { name: 'Load image' })).toHaveCount(2);
    expect(requested).toHaveLength(2);
  } catch {
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
