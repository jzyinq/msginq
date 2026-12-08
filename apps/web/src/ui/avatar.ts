const colors = ['#f2c46d', '#a9d18e', '#e9a6c4', '#b9c7dd', '#ffb59e', '#9fd8d2', '#d3b8f0'];

/** The same person gets the same color everywhere in the room. */
export function avatarColor(memberId: string): string {
  let hash = 0;
  for (const character of memberId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}
