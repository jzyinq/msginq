// All readable under near-black text, and none close to the accent green.
// Eleven, one for each person besides you in a full room.
const colors = [
  '#ffc94d',
  '#8fd6ff',
  '#ff9fb8',
  '#c9b6ff',
  '#ffab7a',
  '#e6e08a',
  '#9fe0dc',
  '#ff8a80',
  '#f0b3ff',
  '#a9b8ff',
  '#d9c3a0',
];

/**
 * Gives everyone a color of their own. Each person keeps a preferred color unless
 * someone listed earlier has it, so colors stay put as people join.
 */
export function avatarColors(memberIds: readonly string[]): ReadonlyMap<string, string> {
  const assigned = new Map<string, string>();
  for (const memberId of memberIds) {
    let hash = 0;
    for (const character of memberId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
    const taken = new Set(assigned.values());
    const order = colors.map((_, index) => colors[(hash + index) % colors.length]);
    assigned.set(memberId, order.find((color) => !taken.has(color)) ?? order[0]);
  }
  return assigned;
}
