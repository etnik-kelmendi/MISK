import type { Queryable } from '../db.js';
import { DAYS_PER_WEEK, type Frequency } from '../plans/routes.js';
import { chooseRegularPro, firstVisitDays, newPlanPattern, plannedStarts, seasonStart, type StartOption, type TimeWindow } from './service.js';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

/** Every set of `count` weekdays, each sorted; at most 35 (three of seven). */
function weekdayCombinations(count: number, from = 0): number[][] {
  if (count === 0) {
    return [[]];
  }
  return WEEKDAYS.slice(from).flatMap((day, index) => weekdayCombinations(count - 1, from + index + 1).map((rest) => [day, ...rest]));
}

/** How unevenly visits fall over the week: the sum of the squared gaps between them, smallest when evenly spread. */
function unevenness(days: number[]): number {
  return days.reduce((sum, day, index) => {
    const next = days[index + 1] ?? (days[0] ?? day) + 7;
    return sum + (next - day) ** 2;
  }, 0);
}

export interface DayChoice {
  days: number[];
  firstVisitOn: string;
}

/**
 * The weekdays a plan could be on, best first (D120): most preferred days, then best spread over the week, then the
 * earliest first visit, then the lowest days. Sets without any possible visit (out of season) are left out.
 * `firstDays` has the first possible visit of each weekday.
 */
export function dayChoices(frequency: Frequency, preferred: number[], firstDays: ReadonlyMap<number, string>): DayChoice[] {
  const wanted = (days: number[]) => days.filter((day) => preferred.includes(day)).length;
  return weekdayCombinations(DAYS_PER_WEEK[frequency])
    .flatMap((days): DayChoice[] => {
      const [firstVisitOn] = days.flatMap((day) => firstDays.get(day) ?? []).sort();
      return firstVisitOn ? [{ days, firstVisitOn }] : [];
    })
    .sort(
      (a, b) =>
        wanted(b.days) - wanted(a.days) ||
        unevenness(a.days) - unevenness(b.days) ||
        a.firstVisitOn.localeCompare(b.firstVisitOn) ||
        a.days.join().localeCompare(b.days.join()),
    );
}

interface QuoteInput {
  plan: { categoryId: string; visitMinutes: number; seasonal: boolean; seasonFrom: number | null; seasonTo: number | null };
  frequency: Frequency;
  preferredDays: number[];
  timeWindow: TimeWindow;
  start: StartOption;
  postcode: string;
  customerId: string;
}

/**
 * The days a new plan gets (D120): the best choice with a regular pro who is free for every planned visit, by the
 * rules subscribing uses. Only reads. Which pro it would be is never given out: it is decided when subscribing.
 */
export async function resolveDays(
  db: Queryable,
  input: QuoteInput,
  timezone: string,
): Promise<(DayChoice & { preferredDaysMet: boolean; seasonStartsOn: string | null }) | 'off_season' | 'no_pro_available'> {
  const { plan, frequency, preferredDays } = input;
  const seasonStartsOn = await seasonStart(db, plan, timezone);
  const choices = dayChoices(frequency, preferredDays, await firstVisitDays(db, { ...plan, start: input.start, startsOn: seasonStartsOn }, timezone));
  if (choices.length === 0) {
    return 'off_season';
  }
  // A weekday's visits do not depend on the plan's other days (a plan every 2 weeks has only one day), so each
  // weekday is planned once, however many sets of days it is part of.
  const planned = new Map<number, Date[]>();
  const startsOn = async (day: number, firstDay: string): Promise<Date[]> => {
    const starts = planned.get(day) ?? (await plannedStarts(db, newPlanPattern({ ...input, days: [day], firstDay }), timezone));
    planned.set(day, starts);
    return starts;
  };
  for (const choice of choices) {
    const starts: Date[] = [];
    for (const day of choice.days) {
      starts.push(...(await startsOn(day, choice.firstVisitOn)));
    }
    const proId = await chooseRegularPro(db, {
      categoryId: plan.categoryId,
      postcode: input.postcode,
      days: choice.days,
      starts,
      visitMinutes: plan.visitMinutes,
      customerId: input.customerId,
    });
    if (proId) {
      const met = choice.days.filter((day) => preferredDays.includes(day)).length;
      return { ...choice, preferredDaysMet: met >= Math.min(DAYS_PER_WEEK[frequency], preferredDays.length), seasonStartsOn };
    }
  }
  return 'no_pro_available';
}
