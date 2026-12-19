import type { MessageReceipts, ReceiptStatus } from '../room/receipts';

export function formatRecipientStatus(status: ReceiptStatus): string {
  switch (status) {
    case 'not-delivered':
      return 'Left before it arrived';
    case 'pending':
      return 'Waiting to connect';
    case 'viewed':
      return 'Seen';
    default:
      return status[0].toUpperCase() + status.slice(1);
  }
}

export function undeliveredCount(receipts: MessageReceipts): number {
  return receipts.recipients.filter(({ status }) => status === 'not-delivered').length;
}

export function formatReceiptSummary(receipts: MessageReceipts): string {
  const { total, delivered, viewed, waiting } = receipts;
  if (waiting) return 'They’ll see this when they join';
  const failed = undeliveredCount(receipts);
  if (failed > 0) return total === 1 ? 'Not delivered' : `Not delivered to ${failed} of ${total}`;
  if (viewed === total) return total === 1 ? 'Seen' : 'Seen by everyone';
  if (viewed > 0) return `Seen by ${viewed} of ${total}`;
  if (delivered === total) return 'Delivered';
  return delivered > 0 ? `Delivered to ${delivered} of ${total}` : 'Sending…';
}
