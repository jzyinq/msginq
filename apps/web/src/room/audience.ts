const maxAssignments = 4096;

/** Room-lifetime assignments; author is the authenticated key ID. */
export function createAudienceAssignments() {
  const authors = new Map<string, Map<string, readonly string[]>>();
  let count = 0;
  return {
    assign(authorKeyId: string, messageId: string, recipients: readonly string[]): readonly string[] {
      const existing = authors.get(authorKeyId)?.get(messageId);
      if (existing) return existing;
      if (count >= maxAssignments) throw new Error('audience-capacity');
      let messages = authors.get(authorKeyId);
      if (!messages) {
        messages = new Map();
        authors.set(authorKeyId, messages);
      }
      const assignment = Object.freeze([...recipients]);
      messages.set(messageId, assignment);
      count++;
      return assignment;
    },
    clear(): void {
      authors.clear();
      count = 0;
    },
  };
}
