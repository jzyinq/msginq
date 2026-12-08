import { test, expect, type Page } from '@playwright/test';

async function createRoom(page: Page, baseURL: string, opener: string): Promise<string> {
  await page.goto(baseURL);
  await page.getByLabel('Opening message').fill(opener);
  await page.getByRole('button', { name: 'Create conversation' }).click();
  await page.getByRole('button', { name: 'New single-use invite' }).click();
  const link = await page.getByLabel('Invite link').inputValue();
  await page.getByRole('button', { name: 'Close' }).click();
  return link;
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByLabel('Message', { exact: true })).toHaveText('');
}

// Errors are replaced so that reports never contain invite links.
test('multi-line messages arrive and the timeline follows new ones', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    const [host, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await guest.goto(await createRoom(host, baseURL!, 'Scroll opener'));
    await expect(guest.getByText('Scroll opener')).toBeVisible({ timeout: 30000 });
    stage = 'multi-line message';
    await send(host, 'first line\n\tsecond line');
    await expect.poll(() => guest.locator('.bubble').last().textContent()).toBe('first line\n\tsecond line');
    stage = 'follow new messages';
    for (let index = 0; index < 8; index++) await send(host, `message ${index}\nmore`);
    for (const page of [host, guest]) await expect(page.getByText('message 7')).toBeInViewport();
    stage = 'keep position while reading older messages';
    const timeline = guest.getByRole('log');
    await timeline.evaluate((element) => { element.scrollTop = 0; });
    await send(host, 'while reading');
    await expect(guest.getByText('while reading')).toBeAttached();
    expect(await timeline.evaluate((element) => element.scrollTop)).toBe(0);
    stage = 'own message returns to the end';
    await send(guest, 'guest reply');
    await expect(guest.getByText('guest reply')).toBeInViewport();
  } catch {
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('the composer shows formatting and sends with Enter', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    const [page, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await guest.goto(await createRoom(page, baseURL!, 'Composer opener'));
    await expect(guest.getByText('Composer opener')).toBeVisible({ timeout: 30000 });
    const editor = page.getByLabel('Message', { exact: true });
    const bubble = guest.locator('.bubble').last();
    const sent = async (html: string) => {
      await page.keyboard.press('Enter');
      await expect(editor).toHaveText('');
      await expect.poll(() => bubble.evaluate((element) => element.innerHTML.replace(/<!--.*?-->| class="[^"]*"/gu, ''))).toBe(html);
    };
    await editor.click();
    stage = 'toolbar';
    await page.getByRole('button', { name: 'Bold' }).click();
    await page.keyboard.type('bold');
    await expect(editor).toHaveText('bold');
    await expect(editor.locator('b')).toHaveText('bold');
    await page.keyboard.press('Control+b');
    await page.keyboard.type(' plain ');
    await page.getByRole('button', { name: 'Code' }).click();
    await page.keyboard.type('a*b*');
    await page.getByRole('button', { name: 'Code' }).click();
    await page.keyboard.type(' end');
    await sent('<strong>bold</strong> plain <code>a*b*</code> end');
    stage = 'new line';
    await page.keyboard.type('one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('two');
    await sent('one\n\ntwo');
    stage = 'typed shortcuts';
    await page.keyboard.type('**b** *i* ***bi*** `c` [l](https://example.com) 2*3*4');
    await expect(editor).toHaveText('b i bi c l 2*3*4');
    await sent('<strong>b</strong> <em>i</em> <strong><em>bi</em></strong> <code>c</code> ' +
      '<a target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" href="https://example.com/">l</a> 2*3*4');
    stage = 'selection';
    await page.keyboard.type('first');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('second');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+b');
    await page.keyboard.press('Control+i');
    await sent('<strong><em>first</em></strong>\n<strong><em>second</em></strong>');
    stage = 'paste';
    await page.evaluate(() => document.addEventListener('copy', (event) => {
      event.preventDefault();
      event.clipboardData!.setData('text/plain', 'x **y**\n\n\tz\u0001');
      event.clipboardData!.setData('text/html', '<img src="https://privacy-probe.invalid/x">');
    }, { once: true }));
    await page.keyboard.type('copy');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await expect(editor.locator('img')).toHaveCount(0);
    await sent('x **y**\n\n\tz');
    stage = 'empty message';
    const count = await page.locator('.bubble').count();
    await page.keyboard.press('Enter');
    await expect(page.locator('.bubble')).toHaveCount(count);
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('an invite opens in a tab that already shows the app', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    const [first, second, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    const firstLink = await createRoom(first, baseURL!, 'First room');
    const secondLink = await createRoom(second, baseURL!, 'Second room');
    stage = 'join from the start page';
    await guest.goto(baseURL!);
    await expect(guest.getByRole('button', { name: 'Create conversation' })).toBeVisible();
    await guest.evaluate(() => { (window as any).samePage = true; });
    await guest.goto(firstLink);
    await expect(guest.getByText('First room')).toBeVisible({ timeout: 30000 });
    expect(await guest.evaluate(() => location.hash)).toBe('');
    stage = 'decline leaving the current room';
    guest.once('dialog', (dialog) => dialog.dismiss());
    await guest.goto(secondLink);
    await expect(guest.getByText('First room')).toBeVisible();
    expect(await guest.evaluate(() => location.hash)).toBe('');
    stage = 'switch rooms';
    guest.once('dialog', (dialog) => dialog.accept());
    await guest.goto(secondLink);
    await expect(guest.getByText('Second room')).toBeVisible({ timeout: 30000 });
    await expect(guest.getByText('First room')).toHaveCount(0);
    expect(await guest.evaluate(() => (window as any).samePage)).toBe(true);
    stage = 'previous room sees the guest leave';
    await expect(first.locator('aside .person').filter({ hasText: 'online' })).toHaveCount(1, { timeout: 30000 });
    stage = 'malformed invite';
    guest.once('dialog', (dialog) => dialog.accept());
    await guest.goto(`${baseURL}/#broken`);
    await expect(guest.getByRole('heading', { name: 'Invalid invitation' })).toBeVisible();
  } catch {
    throw new Error(`E2E failed at: ${stage}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
