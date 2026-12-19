import { test, expect, type Page } from './fixtures';
import { editor, leaveRoom, openRoom } from './helpers';

async function rename(page: Page, name: string) {
  await page.getByRole('button', { name: 'Room menu' }).click();
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.keyboard.press('Escape');
}

test('a renamed guest is shown by the new name, on earlier messages too', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  try {
    const host = await creator.newPage();
    const link = new URL(await openRoom(host, baseURL!, 'Opening')).hash;
    const page = await guest.newPage();
    await page.goto(`${baseURL}/${link}`);
    await expect(page.getByText('Opening')).toBeVisible({ timeout: 30000 });
    await editor(page).pressSequentially('Before the rename');
    await page.getByRole('button', { name: 'Send message' }).click();
    const earlier = host.locator('article').filter({ hasText: 'Before the rename' });
    await expect(earlier).toBeVisible({ timeout: 30000 });
    const former = (await earlier.locator('.author').textContent())!;

    await page.getByRole('button', { name: 'Room menu' }).click();
    await page.getByRole('button', { name: 'Rename' }).click();
    await page.getByLabel('Your name').fill('host');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert')).toHaveText('The app uses that name. Pick another.');
    await page.getByLabel('Your name').fill('Ana');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save' }).click();
    await page.keyboard.press('Escape');
    await expect(earlier.locator('.author')).toHaveText('Ana', { timeout: 30000 });
    await expect(host.getByText(`${former} is now Ana`)).toBeVisible();
    await expect(host.getByText('Ana joined')).toBeVisible();

    // The new name survives the guest's refresh.
    await page.reload();
    await expect(page.getByText('Before the rename')).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: 'Room menu' }).click();
    await expect(page.locator('#room-menu .name').filter({ hasText: 'Ana' })).toBeVisible();
    await page.keyboard.press('Escape');

    await host.getByRole('button', { name: 'Room menu' }).click();
    await host.getByRole('button', { name: 'Rename' }).click();
    await host.getByLabel('Your name').fill(former.toLowerCase());
    await host.getByRole('button', { name: 'Save' }).click();
    await expect(host.getByRole('alert')).toHaveText('Someone in this room is or was called that.');
    await host.keyboard.press('Escape');
    await host.keyboard.press('Escape');
    await rename(host, 'Bo');
    await expect(page.locator('article').filter({ hasText: 'Opening' }).locator('.author')).toHaveText('Bo', {
      timeout: 30000,
    });
    await leaveRoom(host);
  } finally {
    await creator.close();
    await guest.close();
  }
});

test('people rename themselves from the tab on the message box', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  try {
    const host = await creator.newPage();
    const link = new URL(await openRoom(host, baseURL!, 'Opening')).hash;
    const page = await guest.newPage();
    await page.goto(`${baseURL}/${link}`);
    await expect(page.getByText('Opening')).toBeVisible({ timeout: 30000 });
    const hostTab = host.getByRole('button', { name: /^Change name, now / });
    await expect(hostTab).toBeVisible();
    const hostDefault = (await hostTab.getAttribute('aria-label'))!.replace('Change name, now ', '');

    // The tab and the message box share one border color, focused or not.
    const borders = () =>
      host.evaluate(() =>
        ['.tab', '.box'].map((selector) => getComputedStyle(document.querySelector(selector)!).borderTopColor),
      );
    const [restTab, restBox] = await borders();
    expect(restTab).toBe(restBox);
    await editor(host).focus();
    const [focusTab, focusBox] = await borders();
    expect(focusTab).toBe(focusBox);
    expect(focusBox).not.toBe(restBox);
    await hostTab.focus();
    expect(new Set(await borders()).size).toBe(1);

    // The guest starts with the name the others see, ready to replace.
    const tab = page.getByRole('button', { name: /^Change name, now / });
    const former = (await tab.getAttribute('aria-label'))!.replace('Change name, now ', '');
    await tab.click();
    await expect(page.getByLabel('Your name')).toHaveValue(former);
    await page.keyboard.type('Host');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('The app uses that name. Pick another.');
    await page.getByLabel('Your name').fill('Bo');
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('Your name')).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Change name, now ${former}` })).toBeFocused();

    await page.keyboard.press('Enter');
    await page.getByLabel('Your name').fill('Ana');
    await page.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByRole('button', { name: 'Change name, now Ana' })).toBeVisible();
    await expect(host.getByText(`${former} is now Ana`)).toBeVisible({ timeout: 30000 });

    // Keeping your default name is no rename.
    await host.getByRole('button', { name: `Change name, now ${hostDefault}` }).click();
    await host.keyboard.press('Enter');
    await expect(host.getByRole('alert')).toHaveCount(0);
    await expect(host.getByLabel('Your name')).toHaveCount(0);
    await leaveRoom(host);
  } finally {
    await creator.close();
    await guest.close();
  }
});

test('a host renamed before anyone joins is shown by that name to newcomers', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  try {
    const host = await creator.newPage();
    const link = new URL(await openRoom(host, baseURL!, 'Opening')).hash;
    await rename(host, 'Bo');
    await expect(host.getByRole('button', { name: 'Change name, now Bo' })).toBeVisible();
    const page = await guest.newPage();
    await page.goto(`${baseURL}/${link}`);
    const opening = page.locator('article').filter({ hasText: 'Opening' });
    await expect(opening).toBeVisible({ timeout: 30000 });
    await expect(opening.locator('.author')).toHaveText('Bo', { timeout: 30000 });
    await expect(opening.locator('.host')).toHaveText('host');
    await leaveRoom(host);
  } finally {
    await creator.close();
    await guest.close();
  }
});

test('the host has a default name like everyone, marked with a host tag', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  try {
    const host = await creator.newPage();
    const link = new URL(await openRoom(host, baseURL!, 'Opening')).hash;
    const hostTab = host.getByRole('button', { name: /^Change name, now / });
    const hostDefault = (await hostTab.getAttribute('aria-label'))!.replace('Change name, now ', '');
    expect(hostDefault).not.toBe('Host');
    // The host sees the tag on their own badge too.
    await expect(host.locator('article').filter({ hasText: 'Opening' }).locator('.host')).toHaveText('host');

    const page = await guest.newPage();
    await page.goto(`${baseURL}/${link}`);
    const opening = page.locator('article').filter({ hasText: 'Opening' });
    await expect(opening.locator('.author')).toHaveText(hostDefault, { timeout: 30000 });
    await expect(opening.locator('.host')).toHaveText('host');
    await expect(page.locator(`.seat[title="${hostDefault} (host)"] .host`)).toHaveText('host');

    // The guest's own messages carry no tag.
    await editor(page).pressSequentially('From the guest');
    await page.getByRole('button', { name: 'Send message' }).click();
    const reply = host.locator('article').filter({ hasText: 'From the guest' });
    await expect(reply).toBeVisible({ timeout: 30000 });
    await expect(reply.locator('.host')).toHaveCount(0);

    await page.getByRole('button', { name: 'Room menu' }).click();
    await expect(
      page.locator('#room-menu li').filter({ hasText: hostDefault }).getByText('host', { exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await leaveRoom(host);
  } finally {
    await creator.close();
    await guest.close();
  }
});
