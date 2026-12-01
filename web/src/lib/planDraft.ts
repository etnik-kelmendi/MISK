import type { Frequency, JobSize, PlanStart, TimeWindow } from '../api/types';

export const FREQUENCIES: readonly Frequency[] = ['every_2_weeks', 'weekly', 'twice_weekly', 'three_times_weekly'];
export const SIZES: readonly JobSize[] = ['S', 'M', 'L'];
export const WINDOWS: readonly TimeWindow[] = ['morning', 'afternoon'];
export const STARTS: readonly PlanStart[] = ['asap', 'next_week', 'in_2_weeks'];
export const ADDRESS_MAX = 200;
export const NOTES_MAX = 1000;

/** What the customer chose in the Plan builder (D120). Never how they pay or whether they accepted the terms. */
export interface PlanDraft {
  planId: string;
  frequency: Frequency;
  size: JobSize;
  withAddon: boolean;
  /** Preferred weekdays (1 = Monday), sorted: any number, also none. */
  days: number[];
  timeWindow: TimeWindow;
  start: PlanStart;
  address: string;
  postcode: string;
  notes: string;
  /** "Continue to payment" was tapped with everything filled in, so the payment page may open. */
  ready: boolean;
}

/** The one place the draft is kept, so that a reload keeps it; it belongs to one account (D120). */
const KEY = 'misk.planDraft';

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const isOneOf = <T extends string>(options: readonly T[], value: unknown): value is T => options.some((option) => option === value);
const isDays = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((day) => Number.isInteger(day) && day >= 1 && day <= 7) && new Set(value).size === value.length;

/** A draft read from storage, or null when anything about it is not as the builder would have written it. */
export function parseDraft(value: unknown): PlanDraft | null {
  if (typeof value !== 'object' || value === null) return null;
  const { planId, frequency, size, withAddon, days, timeWindow, start, address, postcode, notes, ready } = value as Record<string, unknown>;
  if (
    !isText(planId, 64) ||
    !isOneOf(FREQUENCIES, frequency) ||
    !isOneOf(SIZES, size) ||
    typeof withAddon !== 'boolean' ||
    !isDays(days) ||
    !isOneOf(WINDOWS, timeWindow) ||
    !isOneOf(STARTS, start) ||
    !isText(address, ADDRESS_MAX) ||
    !isText(postcode, 20) ||
    !isText(notes, NOTES_MAX) ||
    typeof ready !== 'boolean'
  ) {
    return null;
  }
  return { planId, frequency, size, withAddon, days: [...days].sort((a, b) => a - b), timeWindow, start, address, postcode, notes, ready };
}

/** The draft this account left, or null. Another account's draft is removed. */
export function loadDraft(userId: string): PlanDraft | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as { userId?: unknown; draft?: unknown } | null;
    const draft = stored?.userId === userId ? parseDraft(stored.draft) : null;
    if (!draft) clearDraft();
    return draft;
  } catch (error) {
    console.warn('The plan draft could not be read', error);
    clearDraft();
    return null;
  }
}

/** Keeps the draft for this account. Without storage it still lives as long as the page. */
export function saveDraft(userId: string, draft: PlanDraft): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ userId, draft }));
  } catch (error) {
    console.warn('The plan draft could not be kept', error);
  }
}

export function clearDraft(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch (error) {
    console.warn('The plan draft could not be removed', error);
  }
}
