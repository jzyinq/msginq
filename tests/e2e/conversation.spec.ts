import { test, expect, type Page } from './fixtures';
import { inviteLink, names, openRoom } from './helpers';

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
    await guest.goto(await openRoom(host, baseURL!, 'Scroll opener'));
    await expect(guest.getByText('Scroll opener')).toBeVisible({ timeout: 30000 });
    stage = 'multi-line message';
    await send(host, 'first line\n\tsecond line');
    await expect.poll(() => guest.locator('.bubble').last().textContent()).toBe('first line\n\tsecond line');
    stage = 'follow new messages';
    for (let index = 0; index < 8; index++) await send(host, `message ${index}\nmore`);
    for (const page of [host, guest]) await expect(page.getByText('message 7')).toBeInViewport();
    stage = 'keep position while reading older messages';
    const timeline = guest.getByRole('log');
    await timeline.evaluate((element) => {
      element.scrollTop = 0;
    });
    await send(host, 'while reading');
    await expect(guest.getByText('while reading')).toBeAttached();
    expect(await timeline.evaluate((element) => element.scrollTop)).toBe(0);
    stage = 'own message returns to the end';
    await send(guest, 'guest reply');
    await expect(guest.getByText('guest reply')).toBeInViewport();
  } catch (error) {
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('the composer shows formatting and sends with Enter', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  let stage = 'setup';
  try {
    const [page, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    await guest.goto(await openRoom(page, baseURL!, 'Composer opener'));
    await expect(guest.getByText('Composer opener')).toBeVisible({ timeout: 30000 });
    const editor = page.getByLabel('Message', { exact: true });
    const bubble = guest.locator('.bubble').last();
    const sent = async (html: string) => {
      await page.keyboard.press('Enter');
      await expect(editor).toHaveText('');
      await expect
        .poll(() => bubble.evaluate((element) => element.innerHTML.replace(/<!--.*?-->| class="[^"]*"/gu, '')))
        .toBe(html);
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
    await expect(editor.locator('font[face=monospace]')).toHaveText('c');
    await sent(
      '<strong>b</strong> <em>i</em> <strong><em>bi</em></strong> <code>c</code> ' +
        '<a target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" href="https://example.com/" title="https://example.com/">l</a> 2*3*4',
    );
    stage = 'plain address';
    await page.keyboard.type('see https://example.com/a_b.');
    await page.keyboard.press('Enter');
    await expect(guest.getByRole('link', { name: 'https://example.com/a_b', exact: true })).toHaveAttribute(
      'href',
      'https://example.com/a_b',
    );
    stage = 'selection';
    await page.keyboard.type('first');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('second');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+b');
    await page.keyboard.press('Control+i');
    await sent('<strong><em>first</em></strong>\n<strong><em>second</em></strong>');
    stage = 'paste';
    await page.evaluate(() =>
      document.addEventListener(
        'copy',
        (event) => {
          event.preventDefault();
          event.clipboardData!.setData('text/plain', 'x **y**\n\n\tz\u0001');
          event.clipboardData!.setData('text/html', '<img src="https://privacy-probe.invalid/x">');
        },
        { once: true },
      ),
    );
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
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('an invite opens in a tab that already shows the app', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    const [first, second, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    const firstLink = await openRoom(first, baseURL!, 'First room');
    const secondLink = await openRoom(second, baseURL!, 'Second room');
    stage = 'join from the start page';
    await guest.goto(baseURL!);
    await expect(guest.getByRole('button', { name: 'Copy invite link' })).toBeVisible();
    await guest.evaluate(() => {
      (window as any).samePage = true;
    });
    await guest.goto(firstLink);
    await expect(guest.getByText('First room')).toBeVisible({ timeout: 30000 });
    stage = 'decline leaving the current room';
    guest.once('dialog', (dialog) => dialog.dismiss());
    await guest.goto(secondLink);
    await expect(guest.getByText('First room')).toBeVisible();
    expect(await guest.evaluate(() => location.href)).toBe(firstLink);
    stage = 'switch rooms';
    guest.once('dialog', (dialog) => dialog.accept());
    await guest.goto(secondLink);
    await expect(guest.getByText('Second room')).toBeVisible({ timeout: 30000 });
    await expect(guest.getByText('First room')).toHaveCount(0);
    expect(await guest.evaluate(() => (window as any).samePage)).toBe(true);
    stage = 'previous room sees the guest leave';
    await expect.poll(() => names(first), { timeout: 30000 }).toEqual(['You (host)']);
    await expect(first.getByText(/ left$/)).toBeVisible();
    stage = 'malformed invite';
    guest.once('dialog', (dialog) => dialog.accept());
    await guest.goto(`${baseURL}/#broken`);
    await expect(guest.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible();
  } catch (error) {
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('one click copies the shared link, and a replaced link stops working', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext()));
  let stage = 'setup';
  try {
    await contexts[0].grantPermissions(['clipboard-read', 'clipboard-write']);
    const [host, guest, late] = await Promise.all(contexts.map((context) => context.newPage()));
    const clipboard = () => host.evaluate(() => navigator.clipboard.readText());
    await host.goto(baseURL!);
    stage = 'copy from the start page';
    await host.getByRole('button', { name: 'Copy invite link' }).first().click();
    await expect(host.getByText('Link copied. Anyone who has it can join.')).toBeVisible();
    const link = await clipboard();
    expect(link === (await inviteLink(host))).toBe(true);
    await guest.goto(link);
    stage = 'join without an opening message';
    await expect.poll(() => names(host), { timeout: 30000 }).toHaveLength(2);
    await send(host, 'no opener needed');
    await expect(guest.getByText('no opener needed')).toBeVisible();
    stage = 'replace the link';
    await host.getByRole('button', { name: 'Room menu' }).click();
    await host.getByRole('button', { name: 'Replace invite link' }).click();
    await expect(host.getByText('New link copied.')).toBeVisible();
    const replacement = await clipboard();
    expect(replacement === link).toBe(false);
    await send(guest, 'still here');
    await expect(host.getByText('still here')).toBeVisible();
    stage = 'old link is refused';
    await late.goto(link);
    await expect(late.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
    stage = 'new link works';
    await late.goto(replacement);
    await expect.poll(() => names(host), { timeout: 30000 }).toHaveLength(3);
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('a phone shares the invite link through the system sheet', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([
    browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true }),
    browser.newContext(),
  ]);
  try {
    const [phone, guest] = await Promise.all(contexts.map((context) => context.newPage()));
    // The real sheet belongs to the system. The first call fails as it does when a tap has expired.
    await phone.addInitScript(() => {
      const calls: ShareData[] = [];
      Object.assign(window, { shareCalls: calls });
      navigator.share = async (data) => {
        calls.push(data!);
        if (calls.length === 1) throw new DOMException('', 'NotAllowedError');
        if (calls.length === 2) throw new DOMException('', 'AbortError');
      };
    });
    const calls = () => phone.evaluate(() => (window as unknown as { shareCalls: ShareData[] }).shareCalls);
    const share = phone.getByRole('button', { name: 'Share invite link' });
    await phone.goto(baseURL!);
    await share.tap();
    await expect(phone.getByText('Your link is ready. Tap share again.')).toBeVisible();
    // The start page takes a moment to fade out, with its own share button.
    await expect(share).toHaveCount(1);
    await share.tap();
    await expect.poll(async () => (await calls()).length).toBe(2);
    await expect(phone.getByText('Copy the link, send it to your people, and talk.')).toBeVisible();
    await share.tap();
    await expect(phone.getByText('Same link for everyone.')).toBeVisible();
    const link = await inviteLink(phone);
    expect((await calls()).every((data) => Object.keys(data).join() === 'url' && data.url === link)).toBe(true);
    await guest.goto(link);
    await expect.poll(() => names(phone), { timeout: 30000 }).toHaveLength(2);
    // The header still fits on a narrow phone.
    await expect(phone.getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
    await expect(share).toBeVisible();
    const count = (await phone.locator('.count').boundingBox())!;
    const copy = (await phone.locator('.copy').boundingBox())!;
    expect(count.x + count.width).toBeLessThanOrEqual(copy.x);
    await phone.screenshot({ path: test.info().outputPath('phone.png') });
    await expect(guest.getByRole('button', { name: 'Share invite link' })).toHaveCount(0);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('a guest can refresh back into a full room', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const contexts = await Promise.all(Array.from({ length: 13 }, () => browser.newContext()));
  let stage = 'setup';
  try {
    const [host, extra, ...guests] = await Promise.all(contexts.map((context) => context.newPage()));
    const link = await openRoom(host, baseURL!, 'Full room');
    for (const guest of guests) {
      await guest.goto(link);
      await expect(guest.getByText('Full room')).toBeVisible({ timeout: 30000 });
    }
    await expect(host.getByRole('button', { name: 'Full', exact: true })).toBeDisabled();
    stage = 'thirteenth person is turned away';
    await extra.goto(link);
    await expect(extra.getByRole('heading', { name: 'The room is full' })).toBeVisible({ timeout: 10000 });
    await send(host, 'the room survives');
    await expect(guests[1].getByText('the room survives')).toBeVisible();
    stage = 'refresh';
    await guests[0].reload();
    await expect(guests[0].getByText('Full room')).toBeVisible({ timeout: 30000 });
    await expect.poll(async () => (await names(host)).length).toBe(12);
    await send(guests[0], 'back again');
    for (const page of [host, guests[10]]) await expect(page.getByText('back again')).toBeVisible({ timeout: 30000 });
  } catch (error) {
    if (process.env.E2E_DIAGNOSTICS === '1') console.error(error);
    throw new Error(`E2E failed at: ${stage}`, { cause: error });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
