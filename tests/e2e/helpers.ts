import { expect, type Page } from '@playwright/test';

export const editor = (page: Page) => page.getByLabel('Message', { exact: true });

/** Opens a room by sending its first message and returns the shared link. */
export async function openRoom(page: Page, baseURL: string, opener: string): Promise<string> {
  await page.goto(baseURL);
  await editor(page).fill(opener);
  await page.keyboard.press('Enter');
  await expect(page.getByText('They’ll see this when they join')).toBeVisible();
  return inviteLink(page);
}

export async function inviteLink(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Room menu' }).click();
  const link = await page.getByLabel('Invite link', { exact: true }).inputValue();
  await page.keyboard.press('Escape');
  return link;
}

export async function leaveRoom(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Room menu' }).click();
  await page.getByRole('button', { name: /^(End room for everyone|Leave room)$/ }).click();
  await page.getByRole('button', { name: /^(End room|Leave)$/ }).click();
}

/** Everyone shown in the room, in order. The page's own person is "You". */
export async function names(page: Page): Promise<(string | null)[]> {
  return page.locator('.avatar').evaluateAll((items) => items.map((item) => item.getAttribute('title')));
}
