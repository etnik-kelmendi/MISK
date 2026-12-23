import type { TFunction } from 'i18next';
import type { Frequency, JobSize, PlanStart, PublicPlan } from '../api/types';
import { displayLocale } from './locale';

/** Average visits a month, as the API counts them. */
export const VISITS_PER_MONTH: Record<Frequency, number> = {
  every_2_weeks: 2.2,
  weekly: 4.3,
  twice_weekly: 8.7,
  three_times_weekly: 13,
};

/** How many weekdays a plan's visits are on for each frequency. */
export const DAYS_PER_WEEK: Record<Frequency, number> = {
  every_2_weeks: 1,
  weekly: 1,
  twice_weekly: 2,
  three_times_weekly: 3,
};

/** Plan prices are for a medium home or garden: small 15% less, large 35% more (same rule as the API). */
export function planSizePrice(priceCents: number, size: JobSize): number {
  return Math.round((priceCents * { S: 85, M: 100, L: 135 }[size]) / 100);
}

/** The plan rules every customer sees (D77): the minimum term with 30 days' notice after it, and the pause rules (0 weeks: no pauses; 0 days: no notice needed, D85). */
export function planRuleTexts(
  t: TFunction,
  rules: { minTermMonths: number; pauseNoticeDays: number; maxPauseWeeks: number },
): { term: string; pause: string } {
  return {
    term: t('planRules.term', { count: rules.minTermMonths }),
    pause:
      rules.maxPauseWeeks === 0
        ? t('planRules.pauseNotAllowed')
        : t('planRules.pause', {
            count: rules.maxPauseWeeks,
            notice: rules.pauseNoticeDays === 0 ? t('planRules.noticeNone') : t('planRules.notice', { count: rules.pauseNoticeDays }),
          }),
  };
}

const DAY_MS = 24 * 3600 * 1000;

/** A calendar day ('YYYY-MM-DD') plus `days` days. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from one calendar day to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Whether text is a real calendar day 'YYYY-MM-DD'. */
export function isCalendarDay(value: string): boolean {
  const at = Date.parse(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
}

/** At most this many skipped visits per calendar month of a plan (D90); the server enforces the same. */
export const SKIPS_PER_MONTH = 2;

/** Skips and moves are possible until this long before a visit (D77, D90); the server checks the same. */
export const CHANGE_NOTICE_HOURS = 24;

/** Whether a visit can still be skipped, moved or have its skip undone: more than 24 hours ahead. */
export function changeable(startsAt: string, now: number = Date.now()): boolean {
  return new Date(startsAt).getTime() - now >= CHANGE_NOTICE_HOURS * 3600 * 1000;
}

/** The last moment a visit can be skipped, moved or have its skip undone: 24 hours before it starts (D169). */
export function changeDeadline(startsAt: string): number {
  return new Date(startsAt).getTime() - CHANGE_NOTICE_HOURS * 3600 * 1000;
}

/**
 * The time left until `deadline`, for a countdown (D169): whole days and hours while a day or more is left, then hours
 * and minutes, then minutes; rounded down, so it never promises more than there is. Null once the deadline has passed.
 */
export function timeLeft(deadline: number, now: number = Date.now()): { unit: 'days' | 'hours' | 'minutes'; days: number; hours: number; minutes: number } | null {
  const ms = deadline - now;
  if (ms <= 0) return null;
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  return { unit: days > 0 ? 'days' : hours > 0 ? 'hours' : 'minutes', days, hours, minutes };
}

/** Visits are planned this far ahead (as on the server). */
export const PLANNING_DAYS = 28;

/** The months a plan runs: "April – October" for a seasonal plan, else "All year". */
export function seasonText(t: TFunction, plan: { seasonal: boolean; seasonFrom: number | null; seasonTo: number | null }): string {
  if (!plan.seasonal) return t('plans.allYear');
  const month = (m: number) => new Intl.DateTimeFormat(displayLocale(), { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2026, m - 1, 15));
  return t('plans.season', { from: month(plan.seasonFrom ?? 1), to: month(plan.seasonTo ?? 12) });
}

/** What the customer pays a month: the server's price for the frequency and size (from /plans), plus the extra. */
export function builderPrice(plan: PublicPlan, choice: { frequency: Frequency; size: JobSize; withAddon: boolean }): number {
  return plan.prices[choice.frequency][choice.size] + (choice.withAddon ? (plan.addonPriceCents ?? 0) : 0);
}

interface SeasonRule {
  seasonal: boolean;
  seasonFrom: number | null;
  seasonTo: number | null;
}

const inSeason = (day: string, plan: SeasonRule) => {
  const month = Number(day.slice(5, 7));
  return !plan.seasonal || (month >= (plan.seasonFrom ?? 1) && month <= (plan.seasonTo ?? 12));
};

/**
 * The first day of the next season when a new plan has to wait for it (D124): it is out of season today, or from
 * tomorrow on, the earliest day a visit can be. Null while the season runs. The same rule as the API's.
 */
export function seasonStart(today: string, plan: SeasonRule): string | null {
  if (inSeason(today, plan) && inSeason(addDays(today, 1), plan)) return null;
  const year = Number(today.slice(0, 4));
  const first = (y: number) => `${y}-${String(plan.seasonFrom ?? 1).padStart(2, '0')}-01`;
  return first(year) > today ? first(year) : first(year + 1);
}

/** The Start choices' days after tomorrow, as the API counts them (D90). */
const START_OFFSET_DAYS: Record<PlanStart, number> = { asap: 0, next_week: 7, in_2_weeks: 14 };

/** Whether a Start choice is within the plan's season (D124). */
export function startInSeason(today: string, plan: SeasonRule, start: PlanStart): boolean {
  return inSeason(addDays(today, 1 + START_OFFSET_DAYS[start]), plan);
}

/** "April 2027" for a calendar day. */
export function monthAndYear(day: string): string {
  return new Intl.DateTimeFormat(displayLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
}

/** The name of month 1 to 12. */
export function monthName(month: number): string {
  return new Intl.DateTimeFormat(displayLocale(), { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2026, month - 1, 15));
}

/** A subscribed plan that waits for its season: made out of season and not charged yet (D124). */
export function waitsForSeason(
  subscription: SeasonRule & { status: string; billingStartsAt?: string | null },
  today: string,
  now: number,
): boolean {
  return (
    (subscription.status === 'active' || subscription.status === 'awaiting_payment') &&
    Boolean(subscription.billingStartsAt) &&
    new Date(subscription.billingStartsAt ?? 0).getTime() > now &&
    seasonStart(today, subscription) !== null
  );
}
