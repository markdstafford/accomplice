export interface Contributor {
  actionId: string;
  sequence: number;
  messageId: string;
}

/** A comparison never changes a choice's history. */
export function mergeCoverage<T extends Contributor>(
  members: readonly string[],
  contributors: readonly T[],
): { winner: T | undefined; partial: boolean } {
  const visible = new Set(members);
  const seen = new Set<string>();
  let winner: T | undefined;
  for (const entry of contributors) {
    if (!visible.has(entry.messageId)) continue;
    seen.add(entry.messageId);
    if (!winner || entry.sequence > winner.sequence) winner = entry;
  }
  return seen.size === visible.size
    ? { winner, partial: false }
    : { winner: undefined, partial: seen.size > 0 };
}
