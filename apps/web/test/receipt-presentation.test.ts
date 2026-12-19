import { describe, expect, it } from 'vitest';
import { formatReceiptSummary, formatRecipientStatus } from '../src/ui/receipt-presentation';

describe('receipt presentation', () => {
  it('summarizes each stage of delivery', () => {
    expect(formatReceiptSummary({ total: 0, delivered: 0, viewed: 0, waiting: true, recipients: [] })).toBe(
      'They’ll see this when they join',
    );
    expect(
      formatReceiptSummary({
        total: 2,
        delivered: 0,
        viewed: 0,
        waiting: false,
        recipients: [
          { peerId: 'a', status: 'pending' },
          { peerId: 'b', status: 'pending' },
        ],
      }),
    ).toBe('Sending…');
    expect(
      formatReceiptSummary({
        total: 2,
        delivered: 0,
        viewed: 0,
        waiting: false,
        recipients: [
          { peerId: 'a', status: 'sent' },
          { peerId: 'b', status: 'pending' },
        ],
      }),
    ).toBe('Sending…');
    expect(
      formatReceiptSummary({
        total: 2,
        delivered: 1,
        viewed: 0,
        waiting: false,
        recipients: [
          { peerId: 'a', status: 'delivered' },
          { peerId: 'b', status: 'pending' },
        ],
      }),
    ).toBe('Delivered to 1 of 2');
    expect(
      formatReceiptSummary({
        total: 2,
        delivered: 2,
        viewed: 1,
        waiting: false,
        recipients: [
          { peerId: 'a', status: 'viewed' },
          { peerId: 'b', status: 'delivered' },
        ],
      }),
    ).toBe('Seen by 1 of 2');
    expect(
      formatReceiptSummary({
        total: 2,
        delivered: 1,
        viewed: 0,
        waiting: false,
        recipients: [
          { peerId: 'a', status: 'delivered' },
          { peerId: 'b', status: 'not-delivered' },
        ],
      }),
    ).toBe('Not delivered to 1 of 2');
  });

  it('speaks plainly about a single reader', () => {
    const summary = (status: 'delivered' | 'viewed' | 'not-delivered') =>
      formatReceiptSummary({
        total: 1,
        delivered: status === 'not-delivered' ? 0 : 1,
        viewed: status === 'viewed' ? 1 : 0,
        waiting: false,
        recipients: [{ peerId: 'a', status }],
      });
    expect([summary('delivered'), summary('viewed'), summary('not-delivered')]).toEqual([
      'Delivered',
      'Seen',
      'Not delivered',
    ]);
  });

  it('explains the status for each person', () => {
    expect((['pending', 'sent', 'delivered', 'viewed', 'not-delivered'] as const).map(formatRecipientStatus)).toEqual([
      'Waiting to connect',
      'Sent',
      'Delivered',
      'Seen',
      'Left before it arrived',
    ]);
  });
});
