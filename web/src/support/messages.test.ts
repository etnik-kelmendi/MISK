import type { SupportConversationRow, SupportMessage } from '../api/types';
import { isNewer, mergeMessages, messageDate, refreshList } from './messages';

const message = (id: string): SupportMessage => ({ id, from: 'customer', body: `Message ${id}`, createdAt: '2026-11-30T10:00:00.000Z' });
const row = (id: string, lastMessageId: string): SupportConversationRow => ({
  id,
  firstName: id,
  lastName: null,
  photoId: null,
  account: 'active',
  lastMessageId,
  lastMessageAt: '2026-11-30T10:00:00.000Z',
  lastFrom: 'customer',
  preview: '',
  unread: 0,
});
const ids = (page: { conversations: SupportConversationRow[] }) => page.conversations.map((r) => r.id);

describe('support message ids (D115)', () => {
  it('compares them as numbers, also beyond what JavaScript counts exactly', () => {
    expect(isNewer('10', '9')).toBe(true);
    expect(isNewer('9', '10')).toBe(false);
    expect(isNewer('9', '9')).toBe(false);
    expect(isNewer('9007199254740993', '9007199254740992')).toBe(true);
  });

  it('puts messages together once each, oldest first', () => {
    const merged = mergeMessages([message('8'), message('10')], [message('9'), message('10'), message('11')]);
    expect(merged.map((m) => m.id)).toEqual(['8', '9', '10', '11']);
  });
});

describe('the date of a message', () => {
  it('shows day and time in the market time zone, and the year when it is not this one', () => {
    const now = new Date('2026-11-30T12:00:00.000Z');
    expect(messageDate('2026-11-30T13:05:00.000Z', 'Europe/Berlin', now)).toBe('Mon 30 Nov, 14:05');
    expect(messageDate('2025-11-03T08:15:00.000Z', 'Europe/Berlin', now)).toBe('3 Nov 2025, 09:15');
  });
});

describe('loading the list again', () => {
  const shown = { conversations: [row('a', '9'), row('b', '8'), row('c', '7'), row('d', '6')], hasMore: true };

  it('keeps the rows below the first page, without showing a conversation that moved up twice', () => {
    const next = refreshList(shown, { conversations: [row('d', '10'), row('a', '9')], hasMore: true });
    expect(ids(next)).toEqual(['d', 'a', 'b', 'c']);
    expect(next.hasMore).toBe(true);
  });

  it('starts over when so much is new that there may be a gap', () => {
    const next = refreshList(shown, { conversations: [row('x', '20'), row('y', '19')], hasMore: true });
    expect(ids(next)).toEqual(['x', 'y']);
    expect(next.hasMore).toBe(true);
  });

  it('is the whole list when one page holds it all', () => {
    const next = refreshList(shown, { conversations: [row('a', '9')], hasMore: false });
    expect(ids(next)).toEqual(['a']);
    expect(next.hasMore).toBe(false);
  });
});
