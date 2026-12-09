import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { REPORT_MONTHS, type ReportMonths, type Reports } from '../../api/types';
import { useResource } from '../../api/useResource';
import { ResourceState } from '../../components/ResourceState';
import { euro, longDate } from '../../lib/format';
import { displayLocale } from '../../lib/locale';

export const DEFAULT_MONTHS: ReportMonths = '3';

const isMonths = (value: string | null): value is ReportMonths => REPORT_MONTHS.some((m) => m === value);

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

/** Revenue and cohort reports (D145): repeat customers, revenue per area and service, and new pros' first jobs. */
export function ReportsPage() {
  const { t } = useTranslation();
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const param = params.get('months');
  const months: ReportMonths = isMonths(param) ? param : DEFAULT_MONTHS;
  const load = useCallback(() => api.get<Reports>(`/admin/overview/reports?months=${months}`), [api, months]);
  const { state, reload } = useResource(load);

  function choose(next: ReportMonths) {
    setParams(next === DEFAULT_MONTHS ? {} : { months: next }, { replace: true });
  }

  return (
    <>
      <div className="row between wrap">
        <div>
          <Link to="/admin" className="small">
            {t('admin.reports.back')}
          </Link>
          <h1>{t('admin.reports.title')}</h1>
          <p className="muted small">{t('admin.reports.intro')}</p>
        </div>
        <div className="seg" role="group" aria-label={t('admin.reports.period')}>
          {REPORT_MONTHS.map((m) => (
            <button key={m} type="button" className={m === months ? 'on' : ''} aria-pressed={m === months} onClick={() => choose(m)}>
              {t('admin.reports.months', { count: Number(m) })}
            </button>
          ))}
        </div>
      </div>
      <ResourceState state={state} reload={reload}>
        {(data) => {
          const c = data.customers;
          const p = data.newPros;
          return (
            <>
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
                <section className="panel" aria-labelledby="areas-heading">
                  <h2 id="areas-heading">{t('admin.reports.perArea')}</h2>
                  <MoneyTable
                    caption={t('admin.reports.perArea')}
                    nameHeader={t('admin.reports.area')}
                    rows={data.areas.map((a) => ({ ...a, key: a.postcode, name: a.name ? `${a.postcode} ${a.name}` : a.postcode }))}
                  />
                </section>
                <section className="panel" aria-labelledby="services-heading">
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
