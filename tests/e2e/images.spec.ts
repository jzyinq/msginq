import { test, expect, type Page } from './fixtures';
import { editor, inviteLink, leaveRoom, openRoom } from './helpers';

// A 1×1 PNG.
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==',
  'base64',
);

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
    await host
      .getByLabel('Message', { exact: true })
      .fill('see https://images.example.test/cat.png and https://images.example.test/missing.png');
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
  } catch (error) {
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

/** Pastes a freshly drawn 480×270 PNG into the message box, as a screenshot would arrive. */
async function pasteImage(page: Page): Promise<void> {
  await editor(page).click();
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 270;
    const context = canvas.getContext('2d')!;
    const gradient = context.createLinearGradient(0, 0, 480, 270);
    gradient.addColorStop(0, '#0b5d3b');
    gradient.addColorStop(1, '#ffc94d');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 480, 270);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'screenshot.png', { type: 'image/png' }));
    document
      .querySelector('[aria-label="Message"]')!
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
}

test('a pasted image uploads, shows for everyone and ends with the room', async ({ browser, baseURL, request }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await guest.goto(await openRoom(host, baseURL!, 'Paste opener'));
    await expect(guest.getByText('Paste opener')).toBeVisible({ timeout: 30000 });
    stage = 'paste uploads and inserts the address';
    await editor(host).fill('look at this');
    await pasteImage(host);
    await expect(editor(host)).toContainText(/look at this\s*http:\/\/127\.0\.0\.1:\d+\/i\/[A-Za-z0-9_-]{22}$/u, {
      timeout: 15000,
    });
    const address = (await editor(host).textContent())!.match(/http\S+\/i\/[A-Za-z0-9_-]{22}/u)![0];
    const stored = await request.get(address);
    expect(stored.status()).toBe(200);
    expect(stored.headers()['content-type']).toBe('image/webp');
    await host.keyboard.press('Enter');
    stage = 'guest sees the image without its address';
    const message = guest.locator('article').filter({ hasText: 'look at this' });
    const image = message.getByRole('img', { name: 'Shared image' });
    await expect(image).toBeVisible({ timeout: 30000 });
    expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(480);
    await expect(message.locator('.bubble')).toHaveText('look at this');
    await expect(message.getByRole('button', { name: 'Load image' })).toHaveCount(0);
    stage = 'overlay shows the image with a link to open it';
    await message.getByRole('button', { name: 'View shared image larger' }).click();
    const viewer = guest.getByRole('dialog', { name: 'Shared image' });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute('href', address);
    await expect(viewer.getByRole('img', { name: 'Shared image' })).toBeVisible();
    expect(guest.context().pages()).toHaveLength(1);
    await guest.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    await message.getByRole('button', { name: 'View shared image larger' }).click();
    await viewer.getByRole('button', { name: 'Close' }).click();
    await expect(viewer).toBeHidden();
    stage = 'image returns after a refresh';
    await guest.reload();
    await expect(
      guest.locator('article').filter({ hasText: 'look at this' }).getByRole('img', { name: 'Shared image' }),
    ).toBeVisible({ timeout: 30000 });
    stage = 'image is deleted when the room ends';
    await leaveRoom(host);
    await expect.poll(async () => (await request.get(address)).status(), { timeout: 15000 }).toBe(404);
  } catch (error) {
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('pasting an image on the start page opens the room', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await host.goto(baseURL!);
    stage = 'paste before the room exists';
    await pasteImage(host);
    await expect(editor(host)).toContainText(/\/i\/[A-Za-z0-9_-]{22}$/u, { timeout: 15000 });
    await expect(host.getByRole('alert')).toHaveCount(0);
    await editor(host).press('End');
    await host.keyboard.type(' first image');
    await host.keyboard.press('Enter');
    await expect(host.getByText('They’ll see this when they join')).toBeVisible();
    stage = 'guest sees the opening image';
    await guest.goto(await inviteLink(host));
    await expect(
      guest.locator('article').filter({ hasText: 'first image' }).getByRole('img', { name: 'Shared image' }),
    ).toBeVisible({ timeout: 30000 });
  } catch (error) {
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
