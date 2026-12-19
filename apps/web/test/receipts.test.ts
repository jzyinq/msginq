import { describe, expect, it } from 'vitest';

import { createReceipts } from '../src/room/receipts';

describe('receipt tracker', () => {
  it('snapshot_counts_two_peers and ignores untargeted receipts', () => {
    const tracker = createReceipts();
    tracker.recordSend('m', ['a', 'b']);
    tracker.recordHandoff('m', 'a');
    tracker.recordReceipt('m', 'a', 'delivered');
    tracker.recordReceipt('m', 'b', 'viewed');
    tracker.recordReceipt('m', 'outsider', 'viewed');
    tracker.recordReceipt('m', 'b', 'delivered');
    expect(tracker.snapshot('m')).toEqual({
      recipients: [
        { peerId: 'a', status: 'delivered' },
        { peerId: 'b', status: 'viewed' },
      ],
      total: 2,
      delivered: 2,
      viewed: 1,
      waiting: false,
    });
  });

  it('new_guest_does_not_change_old_message_audience', () => {
    const tracker = createReceipts();
    const audience = ['a'];
    tracker.recordSend('m', audience);
    audience.push('b');
    tracker.recordSend('m', audience);
    expect(tracker.snapshot('m')?.recipients).toEqual([{ peerId: 'a', status: 'pending' }]);
  });

  it('departure and expiry are terminal while acknowledged states never regress', () => {
    const tracker = createReceipts();
    tracker.recordSend('m', ['a', 'b']);
    tracker.recordHandoff('m', 'a');
    tracker.recordReceipt('m', 'b', 'viewed');
    tracker.recipientLeft('a');
    tracker.recipientLeft('b');
    tracker.recordHandoff('m', 'a');
    expect(tracker.snapshot('m')).toEqual({
      recipients: [
        { peerId: 'a', status: 'not-delivered' },
        { peerId: 'b', status: 'viewed' },
      ],
      total: 2,
      delivered: 1,
      viewed: 1,
      waiting: false,
    });
    tracker.recordReceipt('m', 'a', 'delivered');
    tracker.recordSend('expired', ['c']);
    tracker.expire('expired');
    tracker.recordReceipt('expired', 'c', 'viewed');
    expect(tracker.snapshot('m')?.delivered).toBe(1);
    expect(tracker.snapshot('expired')?.recipients[0]?.status).toBe('not-delivered');
  });

  it('restricts audience growth and handoff to explicitly registered openers', () => {
    const tracker = createReceipts();
    tracker.recordSend('ordinary', ['a']);
    tracker.recordOpening('opening');
    tracker.addOpeningRecipient('ordinary', 'b');
    tracker.addOpeningRecipient('opening', 'b');
    tracker.recordHandoff('opening', 'b');
    expect(tracker.snapshot('ordinary')?.recipients).toEqual([{ peerId: 'a', status: 'pending' }]);
    expect(tracker.snapshot('opening')?.recipients).toEqual([{ peerId: 'b', status: 'sent' }]);
  });

  it('distinguishes an unknown message from a waiting empty audience', () => {
    const tracker = createReceipts();
    expect(tracker.snapshot('unknown')).toBeNull();
    tracker.recordSend('empty', []);
    expect(tracker.snapshot('empty')).toEqual({
      recipients: [],
      total: 0,
      delivered: 0,
      viewed: 0,
      waiting: true,
    });
  });
});
