import type { MessageReceipts, ReceiptStatus } from '../room/receipts';

export function formatRecipientStatus(status: ReceiptStatus): string {
  switch (status) {
    case 'not-delivered': return 'Not delivered';
    default: return status[0].toUpperCase() + status.slice(1);
  }
}

export function formatReceiptSummary(receipts: MessageReceipts): string {
  if (receipts.waiting) return 'Waiting for guests';
  const handedOff = receipts.recipients.filter(({ status }) =>
    status === 'sent' || status === 'delivered' || status === 'viewed').length;
  const failed = receipts.recipients.filter(({ status }) => status === 'not-delivered').length;
  let delivery: string;
  if (receipts.delivered === receipts.total) {
    delivery = 'Delivered to everyone';
  } else if (receipts.delivered > 0) {
    delivery = `Delivered ${receipts.delivered}/${receipts.total}`;
  } else if (handedOff > 0) {
    delivery = `Sent · ${handedOff}/${receipts.total} handed off`;
  } else if (failed === 0) {
    delivery = 'Sending';
  } else {
    delivery = `Not delivered ${failed}`;
  }
  const parts = [delivery];
  if (failed > 0 && receipts.delivered > 0) parts.push(`Not delivered ${failed}`);
  if (receipts.delivered > 0 || receipts.viewed > 0) {
    parts.push(`Viewed ${receipts.viewed}/${receipts.total}`);
  }
  return parts.join(' · ');
}
