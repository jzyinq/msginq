import { describe, expect, it } from 'vitest';
import { formatReceiptSummary, formatRecipientStatus } from '../src/ui/receipt-presentation';

describe('receipt presentation', () => {
  it('distinguishes empty, pending, sent, delivered, partial, and fully acknowledged audiences', () => {
    expect(formatReceiptSummary({ total: 0, delivered: 0, viewed: 0, waiting: true, recipients: [] }))
      .toBe('Waiting for guests');
    expect(formatReceiptSummary({ total: 2, delivered: 0, viewed: 0, waiting: false,
      recipients: [{ peerId: 'a', status: 'pending' }, { peerId: 'b', status: 'pending' }] }))
      .toBe('Sending');
    expect(formatReceiptSummary({ total: 2, delivered: 0, viewed: 0, waiting: false,
      recipients: [{ peerId: 'a', status: 'sent' }, { peerId: 'b', status: 'pending' }] }))
      .toBe('Sent · 1/2 handed off');
    expect(formatReceiptSummary({ total: 2, delivered: 1, viewed: 0, waiting: false,
      recipients: [{ peerId: 'a', status: 'delivered' }, { peerId: 'b', status: 'pending' }] }))
      .toBe('Delivered 1/2 · Viewed 0/2');
    expect(formatReceiptSummary({ total: 2, delivered: 2, viewed: 1, waiting: false,
      recipients: [{ peerId: 'a', status: 'viewed' }, { peerId: 'b', status: 'delivered' }] }))
      .toBe('Delivered to everyone · Viewed 1/2');
    expect(formatReceiptSummary({ total: 2, delivered: 1, viewed: 0, waiting: false,
      recipients: [{ peerId: 'a', status: 'delivered' }, { peerId: 'b', status: 'not-delivered' }] }))
      .toBe('Delivered 1/2 · Not delivered 1 · Viewed 0/2');
  });

  it('uses title-case person statuses', () => {
    expect(['pending', 'sent', 'delivered', 'viewed', 'not-delivered'].map(formatRecipientStatus))
      .toEqual(['Pending', 'Sent', 'Delivered', 'Viewed', 'Not delivered']);
  });
});
