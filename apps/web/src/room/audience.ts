const maxAssignments = 4096;

export interface AudienceAssignment {
  readonly recipients: readonly string[];
  /** Counts up through the room, so everyone can sort messages the same way. */
  readonly order: number;
}

/** Room-lifetime assignments; author is the authenticated key ID. */
export function createAudienceAssignments() {
  const authors = new Map<string, Map<string, AudienceAssignment>>();
  let count = 0;
  return {
    assign(authorKeyId: string, messageId: string, recipients: readonly string[]): AudienceAssignment {
      const existing = authors.get(authorKeyId)?.get(messageId);
      if (existing) return existing;
      if (count >= maxAssignments) throw new Error('audience-capacity');
      let messages = authors.get(authorKeyId);
      if (!messages) {
        messages = new Map();
        authors.set(authorKeyId, messages);
      }
      count++;
      const assignment = Object.freeze({ recipients: Object.freeze([...recipients]), order: count });
      messages.set(messageId, assignment);
      return assignment;
    },
    clear(): void {
      authors.clear();
      count = 0;
    },
  };
}
