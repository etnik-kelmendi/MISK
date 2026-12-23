import { changeable, changeDeadline, timeLeft } from './plans';

const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;

describe('the 24-hour deadline of a plan visit (D169)', () => {
  const startsAt = '2027-01-06T12:00:00.000Z';

  it('falls 24 hours before the visit, the same moment changeable() turns off', () => {
    const deadline = changeDeadline(startsAt);
    expect(new Date(deadline).toISOString()).toBe('2027-01-05T12:00:00.000Z');
    expect(changeable(startsAt, deadline)).toBe(true);
    expect(changeable(startsAt, deadline + 1)).toBe(false);
  });

  it('counts down in days and hours, then hours and minutes, then minutes, rounding down', () => {
    const deadline = changeDeadline(startsAt);
    expect(timeLeft(deadline, deadline - (13 * 24 + 22) * HOUR - 59 * MINUTE)).toEqual({ unit: 'days', days: 13, hours: 22, minutes: 59 });
    expect(timeLeft(deadline, deadline - 24 * HOUR)).toEqual({ unit: 'days', days: 1, hours: 0, minutes: 0 });
    expect(timeLeft(deadline, deadline - 23 * HOUR - 59 * MINUTE - 59_000)).toEqual({ unit: 'hours', days: 0, hours: 23, minutes: 59 });
    expect(timeLeft(deadline, deadline - 59 * MINUTE)).toEqual({ unit: 'minutes', days: 0, hours: 0, minutes: 59 });
    expect(timeLeft(deadline, deadline - 30_000)).toEqual({ unit: 'minutes', days: 0, hours: 0, minutes: 0 });
  });

  it('has nothing left once the deadline has passed', () => {
    const deadline = changeDeadline(startsAt);
    expect(timeLeft(deadline, deadline)).toBeNull();
    expect(timeLeft(deadline, deadline + HOUR)).toBeNull();
  });
});
