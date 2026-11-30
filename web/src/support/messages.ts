import type { SupportConversationRow, SupportMessage } from '../api/types';
import { dateTime, dayKey, longDate, time } from '../lib/format';

/** Message ids are numbers that can be larger than JavaScript counts exactly, so they stay text (D115). */
export function isNewer(id: string, other: string): boolean {
  return id.length === other.length ? id > other : id.length > other.length;
}

/** Both lists together, each message once, oldest first. */
export function mergeMessages(current: SupportMessage[], added: SupportMessage[]): SupportMessage[] {
  if (added.length === 0) return current;
  const byId = new Map([...current, ...added].map((message) => [message.id, message]));
  return [...byId.values()].sort((a, b) => (isNewer(a.id, b.id) ? 1 : -1));
}

/** "Mon 30 Nov, 14:05", with the year when it is not this year's. */
export function messageDate(iso: string, timeZone: string, now = new Date()): string {
  const sameYear = dayKey(iso, timeZone).slice(0, 4) === dayKey(now.toISOString(), timeZone).slice(0, 4);
  return sameYear ? dateTime(iso, timeZone) : `${longDate(iso, timeZone)}, ${time(iso, timeZone)}`;
}

export interface ConversationPage {
  conversations: SupportConversationRow[];
  hasMore: boolean;
}

/**
 * The list after its first page was loaded again: that page, and below it the rows "Show more" had loaded. When no row
 * of the page is as it was before, more may have arrived than fits on it, so the rest is loaded again by "Show more".
 */
export function refreshList(previous: ConversationPage, page: ConversationPage): ConversationPage {
  const known = new Map(previous.conversations.map((row) => [row.id, row.lastMessageId]));
  const last = page.conversations.at(-1);
  if (!last || !page.hasMore || !page.conversations.some((row) => known.get(row.id) === row.lastMessageId)) return page;
  const shown = new Set(page.conversations.map((row) => row.id));
  const kept = previous.conversations.filter((row) => !shown.has(row.id) && isNewer(last.lastMessageId, row.lastMessageId));
  return { conversations: [...page.conversations, ...kept], hasMore: kept.length > 0 ? previous.hasMore : page.hasMore };
}
