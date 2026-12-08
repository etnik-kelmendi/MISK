import type { TFunction } from 'i18next';
import type { JobSize } from '../api/types';

/** What the booking flow starts from when a repeat suggestion opens it (D143): the last booking's size and address. */
export interface BookingPrefill {
  size: JobSize;
  address: string;
  postcode: string;
}

const SIZES = new Set<string>(['S', 'M', 'L']);

/** The prefill a link carried in the router state, checked: anything else is ignored. */
export function readPrefill(state: unknown): BookingPrefill | null {
  const prefill = (state as { prefill?: Partial<BookingPrefill> } | null)?.prefill;
  if (!prefill || typeof prefill.address !== 'string' || typeof prefill.postcode !== 'string' || typeof prefill.size !== 'string')
    return null;
  return SIZES.has(prefill.size) ? { size: prefill.size as JobSize, address: prefill.address, postcode: prefill.postcode } : null;
}

/** "every 2 weeks" for whole weeks, "every 10 days" otherwise. */
export function everyText(t: TFunction, days: number): string {
  return days % 7 === 0 ? t('repeat.everyWeeks', { count: days / 7 }) : t('repeat.everyDays', { count: days });
}

/** "4 weeks" from two weeks on, else "5 days". */
export function agoText(t: TFunction, days: number): string {
  return days >= 14 ? t('repeat.weeks', { count: Math.round(days / 7) }) : t('repeat.days', { count: days });
}
