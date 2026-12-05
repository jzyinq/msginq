export type ReceiptStatus = 'pending' | 'sent' | 'delivered' | 'viewed' | 'not-delivered';

export interface MessageReceipts {
  readonly recipients: readonly { readonly peerId: string; readonly status: ReceiptStatus }[];
  readonly total: number;
  readonly delivered: number;
  readonly viewed: number;
  readonly waiting: boolean;
}

export type ReceiptOptions = Record<string, never>;

export interface ReceiptTracker {
  recordSend(messageId: string, fixedRecipients: readonly string[]): void;
  recordOpening(messageId: string): void;
  addOpeningRecipient(messageId: string, peerId: string): void;
  recordHandoff(messageId: string, peerId: string): void;
  recordReceipt(messageId: string, peerId: string, status: 'delivered' | 'viewed'): void;
  recipientLeft(peerId: string): readonly string[];
  expire(messageId: string): void;
  snapshot(messageId: string): MessageReceipts | null;
}

export function createReceipts(_options: ReceiptOptions = {}): ReceiptTracker {
  const messages = new Map<string, Map<string, ReceiptStatus>>();
  const openings = new Set<string>();
  return {
    recordSend(messageId, fixedRecipients) {
      if (!messages.has(messageId)) {
        messages.set(messageId, new Map(fixedRecipients.map((peerId) => [peerId, 'pending'])));
      }
    },
    recordOpening(messageId) {
      openings.add(messageId);
      if (!messages.has(messageId)) messages.set(messageId, new Map());
    },
    addOpeningRecipient(messageId, peerId) {
      if (!openings.has(messageId)) return;
      const recipients = messages.get(messageId);
      if (recipients && !recipients.has(peerId)) recipients.set(peerId, 'pending');
    },
    recordHandoff(messageId, peerId) {
      const recipients = messages.get(messageId);
      if (recipients?.get(peerId) === 'pending') recipients.set(peerId, 'sent');
    },
    recordReceipt(messageId, peerId, status) {
      const recipients = messages.get(messageId);
      const current = recipients?.get(peerId);
      if (current !== undefined && current !== 'not-delivered') {
        recipients?.set(peerId, current === 'viewed' || status === 'viewed' ? 'viewed' : 'delivered');
      }
    },
    recipientLeft(peerId) {
      const affected: string[] = [];
      for (const [messageId, recipients] of messages) {
        const status = recipients.get(peerId);
        if (status === 'pending' || status === 'sent') {
          recipients.set(peerId, 'not-delivered');
          affected.push(messageId);
        }
      }
      return affected;
    },
    expire(messageId) {
      const recipients = messages.get(messageId);
      if (!recipients) return;
      for (const [peerId, status] of recipients) {
        if (status === 'pending' || status === 'sent') recipients.set(peerId, 'not-delivered');
      }
    },
    snapshot(messageId) {
      const recipients = messages.get(messageId);
      if (!recipients) return null;
      const entries = Array.from(recipients, ([peerId, status]) => ({ peerId, status }));
      return {
        recipients: entries,
        total: entries.length,
        delivered: entries.filter(({ status }) => status === 'delivered' || status === 'viewed').length,
        viewed: entries.filter(({ status }) => status === 'viewed').length,
        waiting: entries.length === 0,
      };
    },
  };
}
