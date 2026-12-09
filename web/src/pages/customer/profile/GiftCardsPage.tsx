import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../api/client';
import { useApi } from '../../../api/ApiContext';
import { useMarket } from '../../../api/MarketContext';
import type { GiftCard, GiftCardReceipt, GiftCardStatus, PaymentStep } from '../../../api/types';
import { useResource } from '../../../api/useResource';
import { ErrorText } from '../../../components/ErrorText';
import { FieldError } from '../../../components/FieldError';
import { Icon } from '../../../components/Icon';
import { ResourceState } from '../../../components/ResourceState';
import { Sheet } from '../../../components/Sheet';
import { dateTime, euro, longDate, parseEuroToCents } from '../../../lib/format';
import { useAction } from '../../../lib/useAction';
import { useValidation } from '../../../lib/useValidation';
import { CardPayment, confirmSavedCard } from '../../../payments/CardPayment';
import {
  brandName,
  initialOption,
  paymentMethodBody,
  PaymentOptionList,
  walletOf,
  type PaymentMethods,
  type PaymentOption,
} from '../../../payments/PaymentOptions';
import { WalletButton, type Wallet } from '../../../payments/WalletButton';
import { AppHeader } from '../../../shells/Shells';

/** What a gift card may be worth, as the API takes it (D142): €5 to €500. */
export const MIN_GIFT_CENTS = 500;
export const MAX_GIFT_CENTS = 50_000;
/** The quick picks; any other amount in whole euros or with cents can be typed. */
export const AMOUNT_PICKS = [2500, 5000, 10_000] as const;
export const MAX_RECIPIENT_LENGTH = 40;
export const MAX_MESSAGE_LENGTH = 200;
/** How often a payment the browser finished is checked until the server has it. */
const WAIT_POLL_MS = 2_000;
const CODE_ID = 'gift-card-code';

const STATUS_BADGE: Record<GiftCardStatus, string> = {
  pending: 'a',
  unpaid: 'grey',
  unused: 'g',
  partly_used: 'g',
  used: 'grey',
  expired: 'grey',
  off: 'grey',
  refunded: 'grey',
};

export interface GiftDraft {
  categoryId: string;
  /** A quick pick in cents, or 'other' for the typed amount. */
  amount: number | 'other';
  other: string;
  recipientName: string;
  message: string;
}

type Field = 'categoryId' | 'amount' | 'recipientName' | 'message';

/** The amount chosen, in cents; null when the typed amount is not one. */
export function giftAmountCents(draft: Pick<GiftDraft, 'amount' | 'other'>): number | null {
  return draft.amount === 'other' ? parseEuroToCents(draft.other) : draft.amount;
}

/** What is wrong with each field, by its translation key; empty when the card can be bought. As the server checks it. */
export function giftDraftProblems(draft: GiftDraft): Partial<Record<Field, string>> {
  const problems: Partial<Record<Field, string>> = {};
  if (!draft.categoryId) problems.categoryId = 'giftCards.problem.trade';
  const cents = giftAmountCents(draft);
  if (cents === null || cents < MIN_GIFT_CENTS || cents > MAX_GIFT_CENTS) problems.amount = 'giftCards.problem.amount';
  const name = draft.recipientName.trim();
  if ([...name].length > MAX_RECIPIENT_LENGTH || name.includes('\n')) problems.recipientName = 'giftCards.problem.recipient';
  if ([...draft.message.trim()].length > MAX_MESSAGE_LENGTH) problems.message = 'giftCards.problem.message';
  return problems;
}

/** Whether this device can hand the code to another app (WhatsApp, Messages, …) through the share sheet. */
function canShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

type Step =
  | { kind: 'form' }
  | { kind: 'pay'; card: GiftCard; payment: PaymentStep }
  | { kind: 'waiting'; id: string }
  | { kind: 'done'; card: GiftCard }
  | { kind: 'failed' };

/**
 * Profile, Gift cards (D142): buy a gift card for a service, paid at once with the same ways to pay as a booking; then
 * its code to copy or share, and the cards bought so far with a receipt for each.
 */
export function GiftCardsPage() {
  const { t } = useTranslation();
  const api = useApi();
  const loadCards = useCallback(() => api.get<{ giftCards: GiftCard[] }>('/gift-cards'), [api]);
  const cards = useResource(loadCards);
  const loadMethods = useCallback(() => api.get<PaymentMethods>('/payment-methods'), [api]);
  const methods = useResource(loadMethods);
  const [step, setStep] = useState<Step>({ kind: 'form' });
  const [receiptFor, setReceiptFor] = useState<string | null>(null);
  const reloadCards = cards.reload;

  const finish = useCallback(
    (card: GiftCard | null) => {
      setStep(card && card.status !== 'unpaid' ? { kind: 'done', card } : { kind: 'failed' });
      reloadCards();
    },
    [reloadCards],
  );

  return (
    <>
      <AppHeader title={t('giftCards.title')} back="/profile" />
      <div className="body">
        <p className="info">
          <Icon name="gift" />
          <span>{t('giftCards.intro')}</span>
        </p>

        {step.kind === 'form' && (
          <ResourceState state={methods.state} reload={methods.reload}>
            {(loaded) => <BuyForm methods={loaded} onStep={setStep} onDone={finish} />}
          </ResourceState>
        )}
        {step.kind === 'pay' && (
          <section aria-label={t('giftCards.payTitle')}>
            <h2 className="h-sm">{t('giftCards.payTitle')}</h2>
            <CardPayment
              payment={step.payment}
              amountLabel={euro(step.card.amountCents)}
              onConfirmed={() => setStep({ kind: 'waiting', id: step.card.id })}
            />
          </section>
        )}
        {step.kind === 'waiting' && <Waiting id={step.id} onDone={finish} />}
        {step.kind === 'done' && <Ready card={step.card} onAnother={() => setStep({ kind: 'form' })} />}
        {step.kind === 'failed' && (
          <div className="card stack" role="alert">
            <p>{t('giftCards.failed')}</p>
            <button type="button" className="btn btn-ghost" onClick={() => setStep({ kind: 'form' })}>
              {t('giftCards.tryAgain')}
            </button>
          </div>
        )}

        <h2 className="h-sm">{t('giftCards.yours')}</h2>
        <ResourceState state={cards.state} reload={cards.reload}>
          {({ giftCards }) => <CardList cards={giftCards} onReceipt={setReceiptFor} />}
        </ResourceState>
      </div>
      {receiptFor && <ReceiptSheet id={receiptFor} onClose={() => setReceiptFor(null)} />}
    </>
  );
}

function BuyForm({ methods, onStep, onDone }: { methods: PaymentMethods; onStep: (step: Step) => void; onDone: (card: GiftCard) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { categories } = useMarket();
  const [draft, setDraft] = useState<GiftDraft>({
    categoryId: categories.length === 1 ? (categories[0]?.id ?? '') : '',
    amount: 5000,
    other: '',
    recipientName: '',
    message: '',
  });
  const [option, setOption] = useState<PaymentOption>(() => initialOption(methods));
  const [unavailable, setUnavailable] = useState<Wallet[]>([]);
  const { run, busy, error } = useAction();
  // The purchase a wallet payment made, so its card shows once the wallet has confirmed.
  const walletPurchase = useRef<string | null>(null);
  const problems = giftDraftProblems(draft);
  const form = useValidation(
    {
      categoryId: problems.categoryId && t(problems.categoryId as 'giftCards.problem.trade'),
      amount: problems.amount && t(problems.amount as 'giftCards.problem.amount'),
      recipientName: problems.recipientName && t(problems.recipientName as 'giftCards.problem.recipient'),
      message: problems.message && t(problems.message as 'giftCards.problem.message'),
    },
    { categoryId: 'gift-trade-first', amount: 'gift-amount-other', recipientName: 'gift-recipient', message: 'gift-message' },
  );
  const cents = giftAmountCents(draft);
  const valid = Object.keys(problems).length === 0 && cents !== null;
  const trade = categories.find((category) => category.id === draft.categoryId);
  const set = (patch: Partial<GiftDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const wallet = walletOf(option);
  const key = methods.publishableKey;

  function create(): Promise<{ giftCard: GiftCard; payment: PaymentStep | null }> {
    const recipientName = draft.recipientName.trim();
    const message = draft.message.trim();
    return api.post<{ giftCard: GiftCard; payment: PaymentStep | null }>('/gift-cards', {
      categoryId: draft.categoryId,
      amountCents: cents,
      ...(recipientName ? { recipientName } : {}),
      ...(message ? { message } : {}),
      paymentMethod: paymentMethodBody(option),
    });
  }

  async function pay(event: FormEvent) {
    event.preventDefault();
    if (!form.check() || !valid) return;
    const result = await run(async () => {
      const created = await create();
      if (created.payment && option.choice === 'card') {
        // The bank wants the customer to confirm the saved card (3-D Secure); the page then waits for the payment.
        try {
          await confirmSavedCard(created.payment);
        } catch (caught) {
          console.warn('Saved card confirmation did not finish', caught);
        }
        return { ...created, payment: null };
      }
      return created;
    });
    if (!result) return;
    if (result.payment) onStep({ kind: 'pay', card: result.giftCard, payment: result.payment });
    else if (result.giftCard.status === 'pending') onStep({ kind: 'waiting', id: result.giftCard.id });
    else onDone(result.giftCard);
  }

  return (
    <form className="stack" onSubmit={(event) => void pay(event)} noValidate aria-labelledby="gift-buy-heading">
      <h2 id="gift-buy-heading" className="h-sm">
        {t('giftCards.buyTitle')}
      </h2>
      <div className="card stack">
        <fieldset className="field">
          <legend className="b">{t('giftCards.trade')}</legend>
          <div className="chips">
            {categories.map((category, index) => (
              <label key={category.id} className={`chip ${draft.categoryId === category.id ? 'on' : ''}`}>
                <input
                  id={index === 0 ? 'gift-trade-first' : undefined}
                  type="radio"
                  name="gift-trade"
                  className="visually-hidden"
                  checked={draft.categoryId === category.id}
                  {...(index === 0 ? form.describe('categoryId') : {})}
                  onChange={() => set({ categoryId: category.id })}
                />
                {category.name}
              </label>
            ))}
          </div>
          <FieldError id="gift-trade-first" message={form.message('categoryId')} />
        </fieldset>

        <fieldset className="field">
          <legend className="b">{t('giftCards.amount')}</legend>
          <div className="chips">
            {AMOUNT_PICKS.map((amount) => (
              <label key={amount} className={`chip ${draft.amount === amount ? 'on' : ''}`}>
                <input
                  type="radio"
                  name="gift-amount"
                  className="visually-hidden"
                  checked={draft.amount === amount}
                  onChange={() => set({ amount })}
                />
                {euro(amount)}
              </label>
            ))}
            <label className={`chip ${draft.amount === 'other' ? 'on' : ''}`}>
              <input
                type="radio"
                name="gift-amount"
                className="visually-hidden"
                checked={draft.amount === 'other'}
                onChange={() => set({ amount: 'other' })}
              />
              {t('giftCards.otherPick')}
            </label>
          </div>
        </fieldset>
        {draft.amount === 'other' && (
          <div className="field">
            <label htmlFor="gift-amount-other">{t('giftCards.otherAmount')}</label>
            <input
              id="gift-amount-other"
              inputMode="decimal"
              autoComplete="off"
              value={draft.other}
              {...form.describe('amount')}
              onChange={(event) => set({ other: event.target.value })}
            />
            <FieldError id="gift-amount-other" message={form.message('amount')} />
          </div>
        )}

        <div className="field">
          <label htmlFor="gift-recipient">{t('giftCards.recipient')}</label>
          <input
            id="gift-recipient"
            autoComplete="off"
            maxLength={MAX_RECIPIENT_LENGTH}
            value={draft.recipientName}
            aria-describedby={form.message('recipientName') ? 'gift-recipient-error' : 'gift-recipient-hint'}
            aria-invalid={form.message('recipientName') ? true : undefined}
            onChange={(event) => set({ recipientName: event.target.value })}
          />
          <FieldError id="gift-recipient" message={form.message('recipientName')} />
          <span id="gift-recipient-hint" className="hint">
            {t('giftCards.recipientHint')}
          </span>
        </div>
        <div className="field">
          <label htmlFor="gift-message">{t('giftCards.message')}</label>
          <textarea
            id="gift-message"
            rows={3}
            maxLength={MAX_MESSAGE_LENGTH}
            value={draft.message}
            aria-describedby={form.message('message') ? 'gift-message-error' : 'gift-message-count'}
            aria-invalid={form.message('message') ? true : undefined}
            onChange={(event) => set({ message: event.target.value })}
          />
          <FieldError id="gift-message" message={form.message('message')} />
          <span id="gift-message-count" className="hint">
            {t('giftCards.messageCount', { count: [...draft.message.trim()].length })}
          </span>
        </div>
      </div>

      <section className="card" aria-label={t('giftCards.total')}>
        <p className="line">
          <span>{trade ? t('giftCards.summary', { trade: trade.name }) : t('giftCards.title')}</span>
          <span>{cents !== null && !problems.amount ? euro(cents) : '–'}</span>
        </p>
        <p className="line">
          <span className="muted">{t('giftCards.noFee')}</span>
          <span>{euro(0)}</span>
        </p>
        <p className="line total">
          <span>{t('giftCards.total')}</span>
          <span>{cents !== null && !problems.amount ? euro(cents) : '–'}</span>
        </p>
      </section>

      <PaymentOptionList methods={methods} option={option} onChange={setOption} unavailable={unavailable} legend={t('review.payment')} />
      <ErrorText error={error} />

      {wallet && key ? (
        unavailable.includes(wallet) ? (
          <button className="cta" type="button" disabled>
            {t('review.walletUnavailable')}
          </button>
        ) : (
          <WalletButton
            key={`${wallet}-${cents ?? 0}`}
            publishableKey={key}
            wallet={wallet}
            amountCents={valid && cents !== null ? cents : MIN_GIFT_CENTS}
            onApproved={async () => {
              // The wallet sheet only opens for a complete form; otherwise the fields say what is missing.
              if (!form.check() || !valid) throw new Error(t('giftCards.problem.form'));
              const created = await create();
              walletPurchase.current = created.giftCard.id;
              return created.payment?.clientSecret ?? null;
            }}
            onDone={() => {
              if (walletPurchase.current) onStep({ kind: 'waiting', id: walletPurchase.current });
            }}
            onUnavailable={() => setUnavailable((current) => (current.includes(wallet) ? current : [...current, wallet]))}
          />
        )
      ) : (
        <button className="cta" type="submit" disabled={busy}>
          <Icon name="lock" />{' '}
          {busy ? t('giftCards.paying') : t('giftCards.pay', { amount: cents !== null && !problems.amount ? euro(cents) : '' })}
        </button>
      )}
    </form>
  );
}

/** Waits for the server to have the payment the browser finished: the webhook turns the card on within seconds. */
function Waiting({ id, onDone }: { id: string; onDone: (card: GiftCard | null) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function look() {
      try {
        const { giftCard } = await api.get<{ giftCard: GiftCard }>(`/gift-cards/${encodeURIComponent(id)}`);
        if (!current) return;
        if (giftCard.status !== 'pending') {
          done.current(giftCard);
          return;
        }
      } catch (caught) {
        // A failed look is tried again; the card also shows in the list once paid.
        if (caught instanceof ApiError && caught.status === 404) {
          if (current) done.current(null);
          return;
        }
        console.warn('Gift card payment check failed', caught);
      }
      if (current) timer = setTimeout(() => void look(), WAIT_POLL_MS);
    }
    void look();
    return () => {
      current = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, id]);

  return (
    <div className="card stack" role="status">
      <p className="b">{t('giftCards.waiting')}</p>
      <p className="small muted">{t('giftCards.waitingText')}</p>
    </div>
  );
}

type Feedback = 'copied' | 'copyByHand' | null;

/** The paid card: its code to copy or share, what it is for, its last day and how to use it. */
function Ready({ card, onAnother }: { card: GiftCard; onAnother: () => void }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  const [feedback, setFeedback] = useState<Feedback>(null);
  const code = card.code ?? '';
  const amount = euro(card.amountCents);
  const lastDay = card.expiresOn ? longDate(card.expiresOn, timezone) : '';

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback('copied');
    } catch {
      // Clipboard access can be refused; the code is selected so it can be copied by hand.
      const field = document.getElementById(CODE_ID) as HTMLInputElement | null;
      field?.focus();
      field?.select();
      setFeedback('copyByHand');
    }
  }

  async function share() {
    try {
      await navigator.share({
        title: t('giftCards.shareTitle'),
        text: t('giftCards.shareText', { trade: card.categoryName, amount, code, date: lastDay }),
      });
    } catch (caught) {
      // Closing the share sheet is not an error; anything else falls back to copying.
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      await copy();
    }
  }

  return (
    <section className="card stack-tight center-text" aria-labelledby="gift-ready-heading">
      <span className="referral-icon" aria-hidden="true">
        <Icon name="gift" />
      </span>
      <h2 id="gift-ready-heading" className="referral-title">
        {t('giftCards.ready')}
      </h2>
      <p className="small muted">
        {t('giftCards.readyText', { amount, trade: card.categoryName })}
        {card.recipientName ? ` · ${t('giftCards.forName', { name: card.recipientName })}` : ''}
      </p>
      <label htmlFor={CODE_ID} className="small b">
        {t('giftCards.codeLabel')}
      </label>
      <input id={CODE_ID} className="link-box referral-link" readOnly value={code} onFocus={(event) => event.currentTarget.select()} />
      <div className="row gap8">
        <button type="button" className="btn btn-ghost grow" onClick={() => void copy()}>
          <Icon name="copy" /> {t('giftCards.copy')}
        </button>
        {canShare() && (
          <button type="button" className="btn btn-primary grow" onClick={() => void share()}>
            <Icon name="share" /> {t('giftCards.share')}
          </button>
        )}
      </div>
      <p className="small muted" role="status">
        {feedback === 'copied'
          ? t('giftCards.copied')
          : feedback === 'copyByHand'
            ? t('giftCards.copyByHand')
            : t('giftCards.lastDay', { date: lastDay })}
      </p>
      <p className="small">{t('giftCards.howTo', { trade: card.categoryName })}</p>
      <button type="button" className="btn btn-ghost" onClick={onAnother}>
        {t('giftCards.buyAnother')}
      </button>
    </section>
  );
}

/** The cards the customer bought, newest first, each with its status and a receipt once paid. */
function CardList({ cards, onReceipt }: { cards: GiftCard[]; onReceipt: (id: string) => void }) {
  const { t } = useTranslation();
  const { timezone } = useMarket();
  if (cards.length === 0) return <p className="small muted">{t('giftCards.none')}</p>;
  return (
    <ul className="stack tight" aria-label={t('giftCards.yours')}>
      {cards.map((card) => (
        <li key={card.id} className="card row between gift-card-row">
          <div className="grow">
            <p className="b">{card.code ?? t('giftCards.waitingCode')}</p>
            <p className="small muted">
              {[card.categoryName, euro(card.amountCents), card.recipientName ? t('giftCards.forName', { name: card.recipientName }) : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {card.status === 'partly_used' && <p className="small">{t('giftCards.left', { amount: euro(card.balanceCents) })}</p>}
            {card.expiresOn && (card.status === 'unused' || card.status === 'partly_used') && (
              <p className="tiny muted">{t('giftCards.lastDay', { date: longDate(card.expiresOn, timezone) })}</p>
            )}
          </div>
          <div className="gift-card-side">
            <span className={`badge ${STATUS_BADGE[card.status]}`}>{t(`giftCards.status.${card.status}`)}</span>
            {card.code && (
              <button
                type="button"
                className="link small"
                aria-label={t('giftCards.receipt.openLabel', { code: card.code })}
                onClick={() => onReceipt(card.id)}
              >
                {t('giftCards.receipt.open')}
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The receipt of one bought card: what, for whom, when, how much and how it was paid. */
function ReceiptSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const load = useCallback(() => api.get<{ receipt: GiftCardReceipt }>(`/gift-cards/${encodeURIComponent(id)}/receipt`), [api, id]);
  const { state, reload } = useResource(load);

  return (
    <Sheet title={t('giftCards.receipt.title')} closeLabel={t('common.close')} onClose={onClose}>
      <ResourceState state={state} reload={reload}>
        {({ receipt }) => {
          const method = receipt.paymentMethod;
          const cardText = method
            ? method.last4
              ? t('giftCards.receipt.cardEnding', { brand: brandName(method.brand), last4: method.last4 })
              : brandName(method.brand)
            : null;
          const walletName =
            method?.wallet === 'apple_pay' ? t('review.applePay') : method?.wallet === 'google_pay' ? t('review.googlePay') : null;
          return (
            <section className="card" aria-label={t('giftCards.receipt.title')}>
              <p className="b">{t('receipt.brand')}</p>
              <div className="receipt-rule" />
              <p className="line">
                <span>{t('giftCards.receipt.line', { code: receipt.code })}</span>
                <span>{euro(receipt.amountCents)}</span>
              </p>
              <p className="line">
                <span className="muted">{t('giftCards.receipt.trade')}</span>
                <span>{receipt.categoryName}</span>
              </p>
              {receipt.recipientName && (
                <p className="line">
                  <span className="muted">{t('giftCards.receipt.for')}</span>
                  <span>{receipt.recipientName}</span>
                </p>
              )}
              <p className="line">
                <span className="muted">{t('giftCards.receipt.paidOn')}</span>
                <span>{dateTime(receipt.paidAt, timezone)}</span>
              </p>
              {cardText && (
                <p className="line">
                  <span className="muted">{t('giftCards.receipt.paidWith')}</span>
                  <span>{walletName ? `${walletName} (${cardText})` : cardText}</span>
                </p>
              )}
              <p className="line total">
                <span>{t('giftCards.receipt.total')}</span>
                <span>{euro(receipt.amountCents)}</span>
              </p>
              <p className="tiny muted">{t('giftCards.receipt.noFee')}</p>
              {receipt.refundedAt && (
                <p className="info amber">
                  <Icon name="repeat" />
                  <span>{t('giftCards.receipt.refundedOn', { date: longDate(receipt.refundedAt, timezone) })}</span>
                </p>
              )}
            </section>
          );
        }}
      </ResourceState>
    </Sheet>
  );
}
