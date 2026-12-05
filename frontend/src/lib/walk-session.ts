/** 这一次模拟遛狗弹过哪些卡，给战报请求的 seen_card_ids 用。只在内存里，刷新就没了（战报照常出）。 */
const seen = new Map<string, string[]>();

export function rememberSeenCards(walkId: string, cardIds: ReadonlyArray<string>): void {
  seen.set(walkId, [...cardIds]);
}

export function seenCardsOf(walkId: string): string[] {
  return [...(seen.get(walkId) ?? [])];
}
