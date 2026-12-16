import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import { REPORT_MONTHS, type ReportMonths, type Reports } from '../../api/types';
import { useResource } from '../../api/useResource';
import { ResourceState } from '../../components/ResourceState';
import { dayKey, euro, longDate } from '../../lib/format';
import { displayLocale } from '../../lib/locale';

export const DEFAULT_MONTHS: ReportMonths = '3';

const isMonths = (value: string | null): value is ReportMonths => REPORT_MONTHS.some((m) => m === value);

/** A custom range may cover at most this many days, both ends included (D149); the API enforces the same. */
export const MAX_RANGE_DAYS = 731;

/** True for a real calendar date written YYYY-MM-DD ("2026-02-30" is not one). */
export function isDay(value: string | null): value is string {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export type RangeError = 'rangeIncomplete' | 'rangeOrder' | 'rangeFuture' | 'rangeTooLong';

/** What is wrong with a custom range (both days included, none after `today`), or null when it is fine. */
export function rangeError(from: string, to: string, today: string): RangeError | null {
  if (!isDay(from) || !isDay(to)) return 'rangeIncomplete';
  if (from > to) return 'rangeOrder';
  if (to > today) return 'rangeFuture';
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return days > MAX_RANGE_DAYS ? 'rangeTooLong' : null;
}

/** "Nov 2026" for a YYYY-MM month. */
export function monthName(month: string): string {
  return new Intl.DateTimeFormat(displayLocale(), { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T12:00:00Z`),
  );
}

/** Share of a cohort in whole percent; null for an empty cohort. */
export function cohortPct(active: number, customers: number): number | null {
  return customers ? Math.round((active * 100) / customers) : null;
}

/** One revenue table: a thin bar beside each amount shows its size against the largest row (one series, no legend). */
function MoneyTable({
  rows,
  caption,
  nameHeader,
}: {
  rows: { key: string; name: string; sub?: string; jobs: number; grossCents: number; miskCents: number }[];
  caption: string;
  nameHeader: string;
}) {
  const { t } = useTranslation();
  const max = Math.max(1, ...rows.map((r) => r.grossCents));
  if (rows.length === 0) return <p className="muted small">{t('admin.reports.noJobs')}</p>;
  return (
    <table className="t report-table">
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{nameHeader}</th>
          <th scope="col" className="num">
            {t('admin.reports.jobs')}
          </th>
          <th scope="col" className="num">
            {t('admin.reports.revenue')}
          </th>
          <th scope="col" className="num">
            {t('admin.reports.miskShare')}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={row.key}
            title={t('admin.reports.rowTitle', {
              name: row.name,
              revenue: euro(row.grossCents),
              share: euro(row.miskCents),
              count: row.jobs,
            })}
          >
            <td>
              {row.name}
              {row.sub && <div className="small muted">{row.sub}</div>}
            </td>
            <td className="num">{row.jobs}</td>
            <td className="num">
              <span className="report-bar" aria-hidden="true">
                <span style={{ width: `${Math.max(2, (row.grossCents / max) * 100)}%` }} />
              </span>
              {euro(row.grossCents)}
            </td>
            <td className="num">{euro(row.miskCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Customers by the month of their first finished job, and the share of them who finished a job in each month since. */
function Cohorts({ cohorts }: { cohorts: Reports['cohorts'] }) {
  const { t } = useTranslation();
  const width = Math.max(...cohorts.map((c) => c.active.length));
  return (
    <div className="table-scroll">
      <table className="t cohort-table">
        <caption className="visually-hidden">{t('admin.reports.cohortsCaption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('admin.reports.firstJob')}</th>
            <th scope="col" className="num">
              {t('admin.reports.customers')}
            </th>
            {Array.from({ length: width }, (_, i) => (
              <th key={i} scope="col" className="num">
                {t('admin.reports.monthOffset', { count: i })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cohorts.map((cohort) => (
            <tr key={cohort.month}>
              <th scope="row">{monthName(cohort.month)}</th>
              <td className="num">{cohort.customers}</td>
              {Array.from({ length: width }, (_, i) => {
                const active = cohort.active[i];
                const pct = active === undefined ? null : cohortPct(active, cohort.customers);
                if (pct === null) return <td key={i} className="cohort-cell empty" />;
                // One hue, light to dark with the share (sequential); the number is always written in the cell.
                return (
                  <td
                    key={i}
                    className={`cohort-cell num ${pct >= 55 ? 'strong' : ''}`}
                    style={{ background: `color-mix(in srgb, var(--brand) ${Math.round(pct * 0.85)}%, var(--card))` }}
                    title={t('admin.reports.cohortCell', { month: monthName(cohort.month), count: active, pct, offset: i })}
                  >
                    {pct}%
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The "Custom range" fields: two days and Apply, checked here before anything is requested (D149). */
function RangeForm({ from, to, today, onApply }: { from: string; to: string; today: string; onApply: (from: string, to: string) => void }) {
  const { t } = useTranslation();
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(to);
  const [error, setError] = useState<RangeError | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const problem = rangeError(start, end, today);
    setError(problem);
    if (!problem) onApply(start, end);
  }

  return (
    <form className="row gap8 wrap filters report-range" onSubmit={submit} aria-label={t('admin.reports.customRange')} noValidate>
      <div className="af">
        <label htmlFor="report-from">{t('admin.reports.from')}</label>
        <input
          id="report-from"
          type="date"
          value={start}
          max={today}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'report-range-error' : undefined}
          onChange={(e) => setStart(e.target.value)}
        />
      </div>
      <div className="af">
        <label htmlFor="report-to">{t('admin.reports.to')}</label>
        <input
          id="report-to"
          type="date"
          value={end}
          min={start || undefined}
          max={today}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'report-range-error' : undefined}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      <button type="submit" className="abtn">
        {t('admin.reports.apply')}
      </button>
      {error && (
        <p id="report-range-error" className="error-text report-range-error" role="alert">
          {t(`admin.reports.${error}`)}
        </p>
      )}
    </form>
  );
}

/** Revenue and cohort reports (D145): repeat customers, revenue per area and service, and new pros' first jobs. */
export function ReportsPage() {
  const { t } = useTranslation();
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const param = params.get('months');
  const { timezone } = useMarket();
  const today = dayKey(new Date().toISOString(), timezone);
  // A custom range in the URL (D149) wins over the presets while it passes the same checks as the form.
  const fromParam = params.get('from') ?? '';
  const toParam = params.get('to') ?? '';
  const customRange = rangeError(fromParam, toParam, today) === null ? { from: fromParam, to: toParam } : null;
  const months: ReportMonths = isMonths(param) ? param : DEFAULT_MONTHS;
  const query = customRange ? `from=${customRange.from}&to=${customRange.to}` : `months=${months}`;
  const load = useCallback(() => api.get<Reports>(`/admin/overview/reports?${query}`), [api, query]);
  const { state, reload } = useResource(load);

  function choose(next: ReportMonths) {
    setParams(next === DEFAULT_MONTHS ? {} : { months: next }, { replace: true });
  }

  function apply(from: string, to: string) {
    setParams({ from, to }, { replace: true });
  }

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <Link to="/admin" className="page-back">
            {t('admin.reports.back')}
          </Link>
          <h1>{t('admin.reports.title')}</h1>
          <p className="page-sub">{t('admin.reports.intro')}</p>
        </div>
        <div className="seg" role="group" aria-label={t('admin.reports.period')}>
          {REPORT_MONTHS.map((m) => (
            <button
              key={m}
              type="button"
              className={!customRange && m === months ? 'on' : ''}
              aria-pressed={!customRange && m === months}
              onClick={() => choose(m)}
            >
              {t('admin.reports.months', { count: Number(m) })}
            </button>
          ))}
        </div>
      </div>
      <RangeForm
        key={`${customRange?.from ?? ''}|${customRange?.to ?? ''}`}
        from={customRange?.from ?? ''}
        to={customRange?.to ?? ''}
        today={today}
        onApply={apply}
      />
      <ResourceState state={state} reload={reload}>
        {(data) => {
          const c = data.customers;
          const p = data.newPros;
          // The window the numbers cover: the chosen days, or the preset's first and last instant.
          const period = t('admin.reports.periodText', {
            from: longDate(data.from ?? data.since, data.timezone),
            to: longDate(data.to ?? data.until, data.timezone),
          });
          return (
            <>
              <p className="small report-period">{period}</p>
              <div className="kpis">
                <div className="kpi">
                  <p className="kl">{t('admin.reports.revenue')}</p>
                  <p className="kv2">{euro(data.totals.grossCents)}</p>
                  <p className="kd">{t('admin.reports.revenueNote', { count: data.totals.jobs, share: euro(data.totals.miskCents) })}</p>
                </div>
                <div className="kpi">
                  <p className="kl">{t('admin.reports.repeatRate')}</p>
                  <p className="kv2">{c.repeatPct === null ? '–' : `${c.repeatPct}%`}</p>
                  <p className="kd">{t('admin.reports.repeatNote', { repeat: c.repeat, count: c.active })}</p>
                </div>
                <div className="kpi">
                  <p className="kl">{t('admin.reports.newCustomers')}</p>
                  <p className="kv2">{c.new}</p>
                  <p className="kd muted">{t('admin.reports.newCustomersNote')}</p>
                </div>
                <div className="kpi">
                  <p className="kl">{t('admin.reports.firstJobDays')}</p>
                  <p className="kv2">{p.medianDays === null ? '–' : t('admin.reports.days', { count: p.medianDays })}</p>
                  <p className="kd">{t('admin.reports.firstJobNote', { done: p.withFirstJob, count: p.approved })}</p>
                </div>
              </div>
              <div className="agrid">
                <section className="panel scroll-x" aria-labelledby="areas-heading">
                  <h2 id="areas-heading">{t('admin.reports.perArea')}</h2>
                  <MoneyTable
                    caption={t('admin.reports.perArea')}
                    nameHeader={t('admin.reports.area')}
                    rows={data.areas.map((a) => ({ ...a, key: a.postcode, name: a.name ? `${a.postcode} ${a.name}` : a.postcode }))}
                  />
                </section>
                <section className="panel scroll-x" aria-labelledby="services-heading">
                  <h2 id="services-heading">{t('admin.reports.perService')}</h2>
                  <MoneyTable
                    caption={t('admin.reports.perService')}
                    nameHeader={t('admin.reports.service')}
                    rows={data.services.map((s) => ({ ...s, key: `${s.trade}|${s.service}`, name: s.service, sub: s.trade }))}
                  />
                  <p className="tiny muted">{t('admin.reports.packageNote')}</p>
                </section>
              </div>
              <section className="panel" aria-labelledby="cohorts-heading">
                <h2 id="cohorts-heading">{t('admin.reports.cohorts')}</h2>
                <p className="small muted">{t('admin.reports.cohortsNote')}</p>
                <Cohorts cohorts={data.cohorts} />
              </section>
              <section className="panel" aria-labelledby="pros-heading">
                <h2 id="pros-heading">{t('admin.reports.newPros')}</h2>
                {p.pros.length === 0 ? (
                  <p className="muted small">{t('admin.reports.noNewPros')}</p>
                ) : (
                  <table className="t">
                    <thead>
                      <tr>
                        <th scope="col">{t('admin.reports.pro')}</th>
                        <th scope="col">{t('admin.reports.approved')}</th>
                        <th scope="col">{t('admin.reports.firstJobDone')}</th>
                        <th scope="col" className="num">
                          {t('admin.reports.daysHeader')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.pros.map((pro) => (
                        <tr key={pro.id}>
                          <td>
                            <Link to={`/admin/providers?open=${pro.id}`}>
                              {[pro.firstName, pro.lastName].filter(Boolean).join(' ') || t('admin.overview.noName')}
                            </Link>
                          </td>
                          <td>{longDate(pro.approvedAt, data.timezone)}</td>
                          <td>
                            {pro.firstJobAt ? (
                              longDate(pro.firstJobAt, data.timezone)
                            ) : (
                              <span className="muted">{t('admin.reports.noJobYet')}</span>
                            )}
                          </td>
                          <td className="num">{pro.days === null ? '–' : pro.days}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          );
        }}
      </ResourceState>
    </>
  );
}
