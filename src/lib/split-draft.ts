/** Naming helpers for the 分帳 rows while they are still being typed. */

export function friendLabel(index: number): string {
  return `朋友 ${index}`;
}

/**
 * First unused 「朋友 N」. Settling works by name, so two rows must never get
 * the same automatic name (e.g. after removing 朋友 1 and adding someone).
 */
export function nextFriendName(names: readonly string[]): string {
  const used = new Set(names.map((name) => name.trim()));
  let index = 1;
  while (used.has(friendLabel(index))) index += 1;
  return friendLabel(index);
}

/** Fill blank names so an amount without a name is not dropped on save. */
export function fillFriendNames(names: readonly string[]): string[] {
  const result = names.map((name) => name.trim());
  for (let i = 0; i < result.length; i += 1) {
    if (!result[i]) result[i] = nextFriendName(result);
  }
  return result;
}
