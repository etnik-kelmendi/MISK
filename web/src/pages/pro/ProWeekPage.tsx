import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import type { ProAvailability, ProProfile } from '../../api/types';
import { useResource } from '../../api/useResource';
import { Icon } from '../../components/Icon';
import { ErrorText } from '../../components/ErrorText';
import { ResourceState } from '../../components/ResourceState';
import { addDays } from '../../lib/calendar';
import { dayKey, dayName, dayParts, euro, isoWeekday, longDate, time, zonedToIso } from '../../lib/format';
import { loadOwnPlanVisits, loadSchedule, type OwnPlanVisit, type ScheduleItem } from '../../lib/proSchedule';
import { useAction } from '../../lib/useAction';
import { OnlineSwitch, saveOnline } from './OnlineSwitch';
import { ProPlansSection } from './ProVisitPage';
import { PRO_PROFILE_PATHS } from './profile/types';

const DAY_MS = 24 * 3600 * 1000;

/** Counted in the week: everything except a visit the customer skipped (D90). */
const counts = (item: ScheduleItem) => item.status !== 'skipped' && item.status !== 'cancelled';

/** Whether the pro is off on a day ("YYYY-MM-DD"): a day off, a holiday, or not one of their working days (D99). */
export function isDayOff(availability: ProAvailability | undefined, key: string, weekday: number): boolean {
  if (!availability) return false;
  return (
    availability.daysOff.some((entry) => entry.day === key) ||
    availability.holidays.some((holiday) => holiday.startsOn <= key && key <= holiday.endsOn) ||
    !availability.workingDays.includes(weekday)
  );
}

/**
 * Noon of each of the 7 calendar days from `start` on, in the market time zone, as ISO text. The days are counted
 * on the calendar, not in 24-hour steps, so a clock change never skips or repeats a day.
 */
export function nextSevenDays(start: Date, timezone: string): string[] {
  const first = dayKey(start.toISOString(), timezone);
  return Array.from({ length: 7 }, (_, i) => {
    const key = addDays(first, i);
    return zonedToIso(key, '12:00', timezone) ?? `${key}T12:00:00.000Z`;
  });
}

/**
 * Why the pro is off on a day, or null when it is a working day (D176). A one-off day off can be undone here; a
 * holiday or a weekday they do not work is changed in Availability.
 */
export function offReason(availability: ProAvailability | undefined, key: string, weekday: number): 'dayOff' | 'holiday' | 'notWorking' | null {
  if (!availability) return null;
  if (availability.daysOff.some((entry) => entry.day === key)) return 'dayOff';
  if (availability.holidays.some((holiday) => holiday.startsOn <= key && key <= holiday.endsOn)) return 'holiday';
  if (!availability.workingDays.includes(weekday)) return 'notWorking';
  return null;
}

/**
 * Under the chosen day (D176): "Take the day off" on a working day, "Work this day" on a one-off day off, and on a
 * holiday or a weekday they do not work, a note with a link to Availability. Plan visits that fall on a new day off
 * still need the pro, so the note says so and links to where they are moved or handed over.
 */
function DayOffControl({
  availability,
  day,
  weekday,
  onChange,
}: {
  availability: ProAvailability;
  day: string;
  weekday: number;
  onChange: (next: ProAvailability) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const action = useAction();
  const [notice, setNotice] = useState<{ day: string; text: string } | null>(null);
  const reason = offReason(availability, day, weekday);
  const entry = availability.daysOff.find((item) => item.day === day);
  const { timezone } = useMarket();
  const visitsThatDay = availability.visitsOnDaysOff.filter((visit) => dayKey(visit.startsAt, timezone) === day).length;

  async function takeOff() {
    const result = await action.run(() => api.post<{ availability: ProAvailability }>('/pro/days-off', { day }));
    if (result) {
      onChange(result.availability);
      setNotice({ day, text: t('week.dayOffTaken') });
    }
  }

  async function workAgain(id: string) {
    const result = await action.run(() => api.delete<{ availability: ProAvailability }>(`/pro/days-off/${encodeURIComponent(id)}`));
    if (result) {
      onChange(result.availability);
      setNotice({ day, text: t('week.dayBack') });
    }
  }

  return (
    <div className="card stack-tight day-off-control">
      {reason === null && (
        <div className="row between gap8">
          <span className="small muted">{t('week.takeDayOffHint')}</span>
          <button type="button" className="mini-btn" disabled={action.busy} onClick={() => void takeOff()}>
            <Icon name="sun" /> {t('week.takeDayOff')}
          </button>
        </div>
      )}
      {reason === 'dayOff' && entry && (
        <div className="row between gap8">
          <span className="small muted">{t('week.dayOffText')}</span>
          <button type="button" className="mini-btn" disabled={action.busy} onClick={() => void workAgain(entry.id)}>
            {t('week.workDay')}
          </button>
        </div>
      )}
      {(reason === 'holiday' || reason === 'notWorking') && (
        <p className="small muted">
          {t(reason === 'holiday' ? 'week.onHoliday' : 'week.notWorkingDay')}{' '}
          <Link to={PRO_PROFILE_PATHS.availability}>{t('week.changeInAvailability')}</Link>
        </p>
      )}
      {reason !== null && visitsThatDay > 0 && (
        <p className="small" role="note">
          {t('week.visitsNeedYou', { count: visitsThatDay })} <Link to={PRO_PROFILE_PATHS.availability}>{t('week.openAvailability')}</Link>
        </p>
      )}
      <ErrorText error={action.error} />
      <p className="tiny muted" role="status">
        {notice?.day === day ? notice.text : ''}
      </p>
    </div>
  );
}

/** One job or plan visit of the chosen day: plan visits have an orange edge, one-off jobs a green one. */
function DayItem({ item, timezone }: { item: ScheduleItem; timezone: string }) {
  const { t } = useTranslation();
  const visit = item.kind === 'visit';
  return (
    <Link to={item.href} className={`job link-card ${visit ? 'rec' : 'one'} ${item.status === 'skipped' ? 'skipped' : ''}`}>
      <span className="jt">{time(item.startsAt, timezone)}</span>
      <span className="grow min0">
        <span className="b small block">{item.title}</span>
        <span className="tiny muted">{item.address}</span>
      </span>
      <span className="right stack-tight">
        <span className="b small block">{euro(item.earningsCents)}</span>
        {visit ? (
          <span className="badge a">
            <Icon name="repeat" /> {t('week.plan')}
          </span>
        ) : (
          <span className="badge g">{t('week.oneOff')}</span>
        )}
        {/* Skipped by the customer (D90): listed, but not expected. */}
        {item.status === 'skipped' && <span className="badge grey">{t('visit.skipped')}</span>}
      </span>
    </Link>
  );
}

/** A visit of the pro's own plan, at their home (D177): marked "Your plan", without earnings, opening My plan. */
function OwnVisitItem({ visit, timezone }: { visit: OwnPlanVisit; timezone: string }) {
  const { t } = useTranslation();
  const skipped = visit.status === 'skipped';
  return (
    <Link to={visit.href} className={`job link-card own ${skipped ? 'skipped' : ''}`}>
      <span className="jt">{time(visit.startsAt, timezone)}</span>
      <span className="grow min0">
        <span className="b small block">{visit.title}</span>
        <span className="tiny muted">{visit.proName ? t('week.ownComes', { name: visit.proName }) : t('week.ownAtHome')}</span>
      </span>
      <span className="right stack-tight">
        <span className="badge blue">
          <Icon name="home" /> {t('week.yourPlan')}
        </span>
        {skipped && <span className="badge grey">{t('visit.skipped')}</span>}
      </span>
    </Link>
  );
}

/** My week (D86, D122): the next 7 days with their earnings and the chosen day's jobs; availability and payouts have their own pages. */
export function ProWeekPage() {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const [start] = useState(() => new Date());
  const days = useMemo(() => nextSevenDays(start, timezone), [start, timezone]);
  const [selected, setSelected] = useState(() => dayKey(start.toISOString(), timezone));

  const loadProfile = useCallback(() => api.get<{ profile: ProProfile }>('/pro/profile'), [api]);
  const profile = useResource(loadProfile);
  const loadJobs = useCallback(
    () => loadSchedule(api, { from: new Date(start.getTime() - DAY_MS), to: new Date(start.getTime() + 8 * DAY_MS) }),
    [api, start],
  );
  const jobs = useResource(loadJobs);
  // The pro's own plans as a customer (D177). Optional: when they cannot be loaded, the week still shows the work.
  const loadOwn = useCallback(async () => {
    try {
      return await loadOwnPlanVisits(api, { from: new Date(start.getTime() - DAY_MS), to: new Date(start.getTime() + 8 * DAY_MS) });
    } catch (error) {
      console.error('Own plan visits could not be loaded', error);
      return [];
    }
  }, [api, start]);
  const own = useResource(loadOwn);
  const ownVisits = own.state.status === 'ready' ? own.state.data : [];

  const current = profile.state.status === 'ready' ? profile.state.data.profile : null;
  const availability = current?.availability;
  const updateProfile = profile.update;
  const setOnline = useCallback(
    async (online: boolean) => {
      if (!current) throw new Error('The profile is not loaded yet');
      const next = await saveOnline(api, current, online);
      updateProfile(() => ({ profile: next }));
      return next;
    },
    [api, current, updateProfile],
  );

  const dayKeys = days.map((d) => dayKey(d, timezone));
  const list = jobs.state.status === 'ready' ? jobs.state.data : [];
  const inWeek = list.filter((item) => dayKeys.includes(dayKey(item.startsAt, timezone)));
  const weekTotal = inWeek.filter(counts).reduce((sum, item) => sum + item.earningsCents, 0);
  const recurring = inWeek.filter((item) => item.kind === 'visit' && counts(item)).length;
  // Every holiday from today on (the server lists only those), each with its dates.
  const holidays = availability?.holidays ?? [];

  return (
    <>
      <header className="prohead">
        <div className="row between">
          <h1>{t('week.title')}</h1>
          {current?.status === 'approved' && <OnlineSwitch profile={current} onChange={setOnline} />}
        </div>
        <div className="row gap8 kpi-row">
          <div className="kpi-dark">
            <p className="tiny subtle">{t('week.thisWeek')}</p>
            <p className="b big">{jobs.state.status === 'ready' ? euro(weekTotal) : '–'}</p>
          </div>
          <div className="kpi-dark">
            <p className="tiny subtle">{t('week.recurring')}</p>
            <p className="b big accent">{jobs.state.status === 'ready' ? recurring : '–'}</p>
          </div>
        </div>
      </header>
      <div className="body">
        {holidays.map((holiday) => (
          <div key={holiday.id} className="info amber" role="note">
            <Icon name="sun" />
            <p>
              <b>{t('week.holiday', { range: `${longDate(holiday.startsOn, 'UTC')} – ${longDate(holiday.endsOn, 'UTC')}` })}</b>{' '}
              {t('week.holidayText')}
              {(availability?.visitsOnDaysOff.length ?? 0) > 0 && ` ${t('week.holidayVisits')}`}
            </p>
          </div>
        ))}
        <ResourceState state={jobs.state} reload={jobs.reload}>
          {(items) => {
            const byDay = new Map<string, ScheduleItem[]>();
            for (const item of items) {
              const key = dayKey(item.startsAt, timezone);
              byDay.set(key, [...(byDay.get(key) ?? []), item]);
            }
            const totals = dayKeys.map((key) => (byDay.get(key) ?? []).filter(counts).reduce((sum, item) => sum + item.earningsCents, 0));
            const max = Math.max(1, ...totals);
            const index = Math.max(0, dayKeys.indexOf(selected));
            const shown = byDay.get(selected) ?? [];
            // A visit of their own plan that the pro does themselves is already listed as work.
            const workVisitIds = new Set(items.map((item) => item.key));
            const ownShown = ownVisits.filter((visit) => dayKey(visit.startsAt, timezone) === selected && !workVisitIds.has(`visit-${visit.visitId}`));
            const selectedIso = days[index] ?? start.toISOString();
            // The heading always names the date, also for today: "Today, Thu 26 Nov · 2 jobs".
            const dayLabel = index === 0 ? t('week.todayDate', { date: dayName(selectedIso, timezone) }) : dayName(selectedIso, timezone);
            const weekday = isoWeekday(selectedIso, timezone);
            const off = isDayOff(availability, selected, weekday);
            return (
              <>
                <section className="card" aria-labelledby="by-day">
                  <div className="row between">
                    <h2 id="by-day" className="b small">
                      {t('week.byDay')}
                    </h2>
                    <span className="tiny muted">{t('week.tapDay')}</span>
                  </div>
                  <div className="bars">
                    {days.map((d, i) => {
                      const key = dayKeys[i] ?? '';
                      const total = totals[i] ?? 0;
                      const parts = dayParts(d, timezone);
                      const label = i === 0 ? t('week.today') : parts.weekday;
                      // The name is the visible amount and day, so it matches what is on screen for speech and voice
                      // control (WCAG 2.5.3), with the date added for screen readers only.
                      return (
                        <button
                          key={key}
                          type="button"
                          className="bcol"
                          aria-pressed={key === selected}
                          onClick={() => setSelected(key)}
                        >
                          {/* The spaces between the spans separate the words of the name; the grid ignores them. */}
                          <span className="tiny b">{total ? euro(total) : ''}</span>{' '}
                          <span
                            className={`bar ${key === selected ? 'hl' : ''}`}
                            style={{ height: `${Math.max(4, (total / max) * 70)}px` }}
                            aria-hidden="true"
                          />
                          <span className="bl">{label}</span>
                          {i !== 0 && (
                            <>
                              {' '}
                              <span className="visually-hidden">{`${parts.day} ${parts.month}`}</span>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </section>
                <h2 className="h-sm row gap8 wrap" id="day-heading">
                  <span>
                    {dayLabel} · {t('week.jobsOn', { count: shown.length })}
                  </span>
                  {off && <span className="badge grey">{t('week.dayOff')}</span>}
                </h2>
                {availability && (
                  <DayOffControl
                    availability={availability}
                    day={selected}
                    weekday={weekday}
                    onChange={(next) => updateProfile((current) => ({ profile: { ...current.profile, availability: next } }))}
                  />
                )}
                {/* An empty working day is free, not off (D176). */}
                {shown.length === 0 ? (
                  <p className="card small muted center">
                    {off ? (
                      <>
                        {t('week.dayOff')} <Icon name="sun" />
                      </>
                    ) : (
                      t('week.noJobs')
                    )}
                  </p>
                ) : (
                  <ul className="stack" aria-labelledby="day-heading">
                    {shown.map((item) => (
                      <li key={item.key}>
                        <DayItem item={item} timezone={timezone} />
                      </li>
                    ))}
                  </ul>
                )}
                {ownShown.length > 0 && (
                  <section className="stack" aria-labelledby="own-heading">
                    <h3 id="own-heading" className="h-sm">
                      {t('week.yourPlanVisits', { count: ownShown.length })}
                    </h3>
                    <ul className="stack" aria-labelledby="own-heading">
                      {ownShown.map((visit) => (
                        <li key={visit.key}>
                          <OwnVisitItem visit={visit} timezone={timezone} />
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            );
          }}
        </ResourceState>
        {/* The plans in the pro's trades moved here from the Jobs page, which follows the design (D86). */}
        <ProPlansSection />
      </div>
    </>
  );
}
