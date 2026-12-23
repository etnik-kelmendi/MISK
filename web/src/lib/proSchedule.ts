import type { Api } from '../api/client';
import type { BookingStatus, JobListItem, ProVisit, Subscription, VisitStatus } from '../api/types';

/** One line in a pro's schedule: a one-off job or a visit of a monthly plan. */
export interface ScheduleItem {
  key: string;
  href: string;
  kind: 'job' | 'visit';
  title: string;
  startsAt: string;
  address: string;
  earningsCents: number;
  status: BookingStatus | VisitStatus;
  /** Finished or skipped: shown in history, left out of "upcoming". */
  closed: boolean;
}

/** One-off jobs and plan visits together, in time order. Without a range: yesterday to a week ahead. */
export async function loadSchedule(api: Api, range?: { from: Date; to: Date }): Promise<ScheduleItem[]> {
  const query = range ? `?from=${encodeURIComponent(range.from.toISOString())}&to=${encodeURIComponent(range.to.toISOString())}` : '';
  const [{ jobs }, { visits }] = await Promise.all([
    api.get<{ jobs: JobListItem[] }>(`/pro/jobs${query}`),
    api.get<{ visits: ProVisit[] }>(`/pro/visits${query}`),
  ]);
  const items: ScheduleItem[] = [
    ...jobs.map((job) => ({
      key: `job-${job.id}`,
      href: `/pro/jobs/${job.id}`,
      kind: 'job' as const,
      title: job.serviceName,
      startsAt: job.startsAt,
      address: job.address,
      earningsCents: job.earningsCents,
      status: job.status,
      closed: job.status === 'completed' || job.status === 'cancelled',
    })),
    ...visits.map((visit) => ({
      key: `visit-${visit.id}`,
      href: `/pro/visits/${visit.id}`,
      kind: 'visit' as const,
      title: visit.planName,
      startsAt: visit.startsAt,
      address: visit.address,
      earningsCents: visit.earningsCents,
      status: visit.status,
      closed: visit.status !== 'planned',
    })),
  ];
  return items.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/** A visit of a monthly plan the pro has themselves, as a customer (D177): shown in My week, never counted as work. */
export interface OwnPlanVisit {
  key: string;
  visitId: string;
  /** My plan in the customer app, the same account (D64). */
  href: string;
  title: string;
  startsAt: string;
  endsAt: string;
  /** Who comes to the pro's home; null while the team is still finding someone. */
  proName: string | null;
  status: VisitStatus;
}

/**
 * The visits of the pro's own plans in a range (D177): planned ones, and skipped ones so the day shows why nobody
 * comes.
 */
export async function loadOwnPlanVisits(api: Api, range: { from: Date; to: Date }): Promise<OwnPlanVisit[]> {
  const { subscriptions } = await api.get<{ subscriptions: Subscription[] }>('/subscriptions');
  const from = range.from.toISOString();
  const to = range.to.toISOString();
  return subscriptions
    .filter((subscription) => subscription.status !== 'cancelled')
    .flatMap((subscription) =>
      subscription.visits
        .filter((visit) => (visit.status === 'planned' || visit.status === 'skipped') && visit.startsAt >= from && visit.startsAt < to)
        .map((visit) => ({
          key: `own-${visit.id}`,
          visitId: visit.id,
          href: `/my-plans/${subscription.id}`,
          title: subscription.planName,
          startsAt: visit.startsAt,
          endsAt: visit.endsAt,
          proName: visit.proName ?? subscription.proName,
          status: visit.status,
        })),
    )
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
