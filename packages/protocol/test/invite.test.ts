import { expect, it } from 'vitest';

import { createIdentity, createInvite, decodeInvite, resolveInvite } from '../src/index';

it('fits an invite into 43 characters and completes it with the right key only', async () => {
  const creator = await createIdentity();
  const { invite, fragment } = await createInvite('room-1', creator.publicKey);
  expect(fragment).toMatch(/^#[A-Za-z0-9_-]{43}$/);
  expect(invite.inviteId).toMatch(/^[A-Za-z0-9_-]{22}$/);
  expect(invite.secret).toHaveLength(32);

  const link = await decodeInvite(fragment);
  if (!link) throw new Error('link did not decode');
  expect(await resolveInvite(link, 'room-1', creator.publicKey)).toEqual(invite);
  const impostor = await createIdentity();
  await expect(resolveInvite(link, 'room-1', impostor.publicKey)).rejects.toThrow('does not match the link');
  await expect(resolveInvite(link, '', creator.publicKey)).rejects.toThrow();
  await expect(resolveInvite(link, 'room-1', { ...creator.publicKey, d: 'private' })).rejects.toThrow();
});

it('gives every link its own secret, unrelated to what the server sees', async () => {
  const creator = await createIdentity();
  const links = await Promise.all([0, 1].map(() => createInvite('room-1', creator.publicKey)));
  expect(links[0].fragment.slice(0, 22)).toBe(links[1].fragment.slice(0, 22));
  expect(links[0].invite.inviteId).not.toBe(links[1].invite.inviteId);
  expect(links[0].invite.secret).not.toEqual(links[1].invite.secret);
  for (const { invite, fragment } of links) expect(fragment).not.toContain(invite.inviteId.slice(0, 8));
});

it('rejects malformed links', async () => {
  const { fragment } = await createInvite('room-1', (await createIdentity()).publicKey);
  for (const broken of [
    '',
    '#',
    fragment.slice(0, -1),
    `${fragment}A`,
    fragment.slice(1),
    '#v1.eyJyb29tSWQiOiJyb29tLTEifQ',
    `${fragment.slice(0, -1)}B`,
    fragment.replace(/.$/, '+'),
  ]) {
    expect(await decodeInvite(broken)).toBeNull();
  }
});
