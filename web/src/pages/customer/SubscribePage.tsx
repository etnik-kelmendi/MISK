import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useOutletContext, useParams } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import type { PlanStart, Postcode, PublicPlan, SavedAddress } from '../../api/types';
import { useResource } from '../../api/useResource';
import { useUser } from '../../auth/AuthContext';
import { ResourceState } from '../../components/ResourceState';
import { dayKey } from '../../lib/format';
import { clearDraft, loadDraft, saveDraft, STARTS, type PlanDraft } from '../../lib/planDraft';
import { seasonStart, startInSeason } from '../../lib/plans';
import type { PaymentOption } from '../../payments/PaymentOptions';

export const weekdayName = (day: number) => `weekday.${day as 1 | 2 | 3 | 4 | 5 | 6 | 7}` as const;

interface PlanDraftContext {
  plans: PublicPlan[];
  plan: PublicPlan;
  postcodes: Postcode[];
  draft: PlanDraft;
  update: (change: Partial<PlanDraft>) => void;
  /** Forgets everything chosen, once the customer has subscribed. */
  reset: () => void;
  /** The way to pay picked on the payment page, kept only while the app is open. */
  option: PaymentOption | null;
  setOption: (option: PaymentOption) => void;
}

/** What the Plan builder and its payment page share. */
export const usePlanDraft = () => useOutletContext<PlanDraftContext>();

/** The three steps of subscribing (D128): the plan, then when and where, then payment. */
const STEPS = ['plan', 'schedule', 'payment'] as const;

/** The steps of subscribing, shown like the booking steps. */
export function PlanSteps({ step }: { step: (typeof STEPS)[number] }) {
  const { t } = useTranslation();
  return (
    <ol className="progress-steps" aria-label={t('subscribe.progress')}>
      {STEPS.map((s) => (
        <li key={s} className={s === step ? 'on' : ''} aria-current={s === step ? 'step' : undefined}>
          {t(`subscribe.steps.${s}`)}
        </li>
      ))}
    </ol>
  );
}

/**
 * When the plan can start (D124): out of season it waits for the next one by itself (`waitsUntil`), in season only
 * the starts before the season ends can be chosen, and `start` is the draft's start or "as soon as possible".
 */
export function usePlanStart(plan: PublicPlan, chosen: PlanStart): { waitsUntil: string | null; starts: PlanStart[]; start: PlanStart } {
  const { timezone } = useMarket();
  const [today] = useState(() => dayKey(new Date().toISOString(), timezone));
  const waitsUntil = seasonStart(today, plan);
  const starts = STARTS.filter((option) => startInSeason(today, plan, option));
  return { waitsUntil, starts, start: waitsUntil === null && starts.includes(chosen) ? chosen : 'asap' };
}

/** Keeps the draft of one account while the customer goes between the builder and the payment page. */
function DraftKeeper({
  userId,
  plans,
  plan,
  postcodes,
  address,
}: {
  userId: string;
  plans: PublicPlan[];
  plan: PublicPlan;
  postcodes: Postcode[];
  address: SavedAddress | null;
}) {
  const [option, setOption] = useState<PaymentOption | null>(null);
  const served = (code: string) => (postcodes.some((p) => p.code === code) ? code : '');
  const fresh = (): PlanDraft => ({
    planId: plan.id,
    frequency: plan.frequency,
    size: 'M',
    withAddon: false,
    days: [],
    timeWindow: 'morning',
    start: 'asap',
    address: address?.address ?? '',
    postcode: served(address?.postcode ?? ''),
    notes: '',
    ready: false,
  });
  const [kept, setKept] = useState<PlanDraft>(() => {
    const stored = loadDraft(userId);
    return stored ? { ...stored, postcode: served(stored.postcode) } : fresh();
  });
  // Opened for another plan, e.g. from Plans: its own frequency and no extra, the rest as chosen before.
  const draft: PlanDraft =
    kept.planId === plan.id
      ? { ...kept, withAddon: kept.withAddon && plan.addonName !== null }
      : { ...kept, planId: plan.id, frequency: plan.frequency, withAddon: false, ready: false };

  const context: PlanDraftContext = {
    plans,
    plan,
    postcodes,
    draft,
    update: (change) => {
      const next = { ...draft, ...change };
      setKept(next);
      saveDraft(userId, next);
    },
    reset: () => {
      clearDraft();
      setKept(fresh());
    },
    option,
    setOption,
  };
  return <Outlet context={context} />;
}

/**
 * The Plan builder (/plans/:id), its schedule page (/plans/:id/schedule) and its payment page (/plans/:id/payment):
 * the plans, served postcodes and the selected address, and the choices made so far, which all three share (D120, D128).
 */
export function SubscribePage() {
  const { id = '' } = useParams();
  const api = useApi();
  const user = useUser();
  const load = useCallback(
    () =>
      Promise.all([
        api.get<{ plans: PublicPlan[] }>('/plans'),
        api.get<{ postcodes: Postcode[] }>('/postcodes'),
        // The address selected on Home (D89) fills in where; without it the customer types one.
        api.get<{ addresses: SavedAddress[] }>('/addresses').catch((error: unknown) => {
          console.warn('Could not load the saved addresses', error);
          return { addresses: [] as SavedAddress[] };
        }),
      ]),
    [api],
  );
  const { state, reload } = useResource(load);
  return (
    <ResourceState state={state} reload={reload}>
      {([{ plans }, { postcodes }, { addresses }]) => {
        const plan = plans.find((p) => p.id === id);
        if (!plan) {
          return <Navigate to="/plans" replace />;
        }
        const selected = addresses.find((a) => a.selected && a.served) ?? null;
        return <DraftKeeper key={user.id} userId={user.id} plans={plans} plan={plan} postcodes={postcodes} address={selected} />;
      }}
    </ResourceState>
  );
}
