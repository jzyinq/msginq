import { test, expect, type Page } from './fixtures';
import { editor, leaveRoom, openRoom } from './helpers';

async function rename(page: Page, name: string) {
  await page.getByRole('button', { name: 'Room menu' }).click();
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.keyboard.press('Escape');
}

const chip = (page: Page, text: string, emoji: string) =>
  page.locator('article').filter({ hasText: text }).locator('.reaction').filter({ hasText: emoji });

test('reactions show under the message with a count, name who reacted, and survive renames and a refresh', async ({
  browser,
  baseURL,
}) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  try {
    const host = await creator.newPage();
    const link = new URL(await openRoom(host, baseURL!, 'Opening')).hash;
    const page = await guest.newPage();
    await page.goto(`${baseURL}/${link}`);
    await expect(page.getByText('Opening')).toBeVisible({ timeout: 30000 });
    await rename(host, 'Bo');
    await editor(page).pressSequentially('Who is driving?');
    await page.getByRole('button', { name: 'Send message' }).click();
    const message = host.locator('article').filter({ hasText: 'Who is driving?' });
    await expect(message).toBeVisible({ timeout: 30000 });

    // Hovering shows the quick reactions.
    await message.locator('.bubble').hover();
    const bar = message.getByRole('toolbar', { name: 'React to this message' });
    await bar.getByRole('button', { name: '👍' }).click();
    await expect(chip(host, 'Who is driving?', '👍').getByRole('button')).toHaveText('👍1');
    await expect(chip(page, 'Who is driving?', '👍').getByRole('button')).toHaveText('👍1', { timeout: 30000 });

    // Hovering a reaction names the people, nothing else.
    await chip(page, 'Who is driving?', '👍').hover();
    await expect(chip(page, 'Who is driving?', '👍').getByRole('tooltip')).toHaveText('Bo');
    await chip(page, 'Who is driving?', '👍').getByRole('button').click();
    await expect(chip(page, 'Who is driving?', '👍').getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    await expect(chip(host, 'Who is driving?', '👍').getByRole('button')).toHaveText('👍2', { timeout: 30000 });
    await chip(host, 'Who is driving?', '👍').hover();
    const guestName = (await page.locator('.tab .name').textContent())!.trim();
    await expect(chip(host, 'Who is driving?', '👍').getByRole('tooltip')).toHaveText(`You and ${guestName}`);

    // The picker finds emoji by name.
    await page
      .locator('article')
      .filter({ hasText: 'Who is driving?' })
      .getByRole('button', { name: 'Add reaction' })
      .last()
      .click();
    await page.getByRole('searchbox', { name: 'Search emoji' }).fill('party');
    await expect(page.getByRole('dialog', { name: 'Pick a reaction' }).getByRole('option')).toHaveCount(3);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Pick a reaction' })).toHaveCount(0);
    await expect(chip(host, 'Who is driving?', '🎉').getByRole('button')).toHaveText('🎉1', { timeout: 30000 });

    // A new name shows on reactions already given.
    await rename(host, 'Cy');
    await chip(page, 'Who is driving?', '👍').hover();
    await expect(chip(page, 'Who is driving?', '👍').getByRole('tooltip')).toHaveText('Cy and you', { timeout: 30000 });

    // The others send reactions back after a refresh.
    await page.reload();
    await expect(chip(page, 'Who is driving?', '👍').getByRole('button')).toHaveText('👍2', { timeout: 30000 });
    await expect(chip(page, 'Who is driving?', '🎉').getByRole('button')).toHaveText('🎉1');

    // Clicking your own reaction takes it back.
    await chip(host, 'Who is driving?', '👍').getByRole('button').click();
    await expect(chip(page, 'Who is driving?', '👍').getByRole('button')).toHaveText('👍1', { timeout: 30000 });
    await leaveRoom(host);
  } finally {
    await creator.close();
    await guest.close();
  }
});

test('each message written before anyone joined takes reactions of its own', async ({ browser, baseURL }) => {
  const creator = await browser.newContext();
  const guest = await browser.newContext();
  try {
    const host = await creator.newPage();
    const link = new URL(await openRoom(host, baseURL!, 'Saturday climbing')).hash;
    await editor(host).fill('Bring a rope');
    await host.keyboard.press('Enter');
    await expect(host.locator('article').filter({ hasText: 'Bring a rope' })).toBeVisible();
    const page = await guest.newPage();
    await page.goto(`${baseURL}/${link}`);
    const line = page.locator('article').filter({ hasText: 'Bring a rope' });
    await expect(line).toBeVisible({ timeout: 30000 });
    await expect(page.locator('article').filter({ hasText: 'Saturday climbing' })).not.toContainText('Bring a rope');

    await line.locator('.bubble').hover();
    await expect(line).toHaveClass(/active/);
    await line.getByRole('toolbar', { name: 'React to this message' }).getByRole('button', { name: '❤️' }).click();
    await expect(chip(host, 'Bring a rope', '❤️').getByRole('button')).toHaveText('❤️1', { timeout: 30000 });
    await expect(host.locator('article').filter({ hasText: 'Saturday climbing' }).locator('.reaction')).toHaveCount(0);
    await leaveRoom(host);
  } finally {
    await creator.close();
    await guest.close();
  }
});
