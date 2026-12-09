import { useCallback, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../../api/ApiContext';
import type { BillingDetails } from '../../../api/types';
import { useResource } from '../../../api/useResource';
import { ErrorText } from '../../../components/ErrorText';
import { FieldError } from '../../../components/FieldError';
import { Icon } from '../../../components/Icon';
import { ResourceState } from '../../../components/ResourceState';
import { useAction } from '../../../lib/useAction';
import { useValidation } from '../../../lib/useValidation';
import { AppHeader } from '../../../shells/Shells';

/** The API's limits (D146). */
export const BILLING_NAME_MAX = 120;
export const BILLING_ADDRESS_MAX = 300;
export const BILLING_ADDRESS_LINES = 6;
/** Two letters, then letters, digits, spaces, dots or dashes: "DE123456789", "CHE-123.456.789". The API checks the same. */
export const VAT_ID = /^[A-Z]{2}[A-Z0-9 .-]{2,18}$/;

/** The address as the API keeps it: trimmed lines, empty ones left out. */
export const addressLines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

function DetailsForm({ saved, available }: { saved: BillingDetails; available: boolean }) {
  const { t } = useTranslation();
  const api = useApi();
  const [name, setName] = useState(saved.billingName ?? '');
  const [address, setAddress] = useState(saved.billingAddress ?? '');
  const [vatId, setVatId] = useState(saved.billingVatId ?? '');
  const [done, setDone] = useState(false);
  const { run, busy, error } = useAction();
  const vat = vatId.trim().toUpperCase();
  const form = useValidation(
    {
      address: addressLines(address).length > BILLING_ADDRESS_LINES && t('invoice.addressLines', { count: BILLING_ADDRESS_LINES }),
      vatId: vat !== '' && !VAT_ID.test(vat) && t('errors.invalid_vat_id'),
    },
    { address: 'billing-address', vatId: 'billing-vat' },
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    setDone(false);
    if (!form.check()) return;
    const result = await run(() =>
      api.put<{ billing: BillingDetails }>('/account/billing', {
        billingName: name.trim() || null,
        billingAddress: addressLines(address).join('\n') || null,
        billingVatId: vat || null,
      }),
    );
    if (result) {
      // The API answers with the details as kept (trimmed, VAT ID in capitals), so the form shows them so.
      setName(result.billing.billingName ?? '');
      setAddress(result.billing.billingAddress ?? '');
      setVatId(result.billing.billingVatId ?? '');
      setDone(true);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div className="card stack">
        <div className="field">
          <label htmlFor="billing-name">
            {t('invoice.name')} <span className="h-note">{t('rating.optional')}</span>
          </label>
          <input
            id="billing-name"
            maxLength={BILLING_NAME_MAX}
            autoComplete="organization"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <span className="hint">{t('invoice.nameHint')}</span>
        </div>
        <div className="field">
          <label htmlFor="billing-address">
            {t('invoice.address')} <span className="h-note">{t('rating.optional')}</span>
          </label>
          <textarea
            id="billing-address"
            rows={4}
            maxLength={BILLING_ADDRESS_MAX}
            autoComplete="street-address"
            value={address}
            {...form.describe('address')}
            onChange={(e) => setAddress(e.target.value)}
          />
          <FieldError id="billing-address" message={form.message('address')} />
          <span className="hint">{t('invoice.addressHint')}</span>
        </div>
        <div className="field">
          <label htmlFor="billing-vat">
            {t('invoice.vatId')} <span className="h-note">{t('rating.optional')}</span>
          </label>
          <input
            id="billing-vat"
            maxLength={24}
            autoCapitalize="characters"
            value={vatId}
            {...form.describe('vatId')}
            onChange={(e) => setVatId(e.target.value)}
          />
          <FieldError id="billing-vat" message={form.message('vatId')} />
        </div>
      </div>
      <div className="info">
        <Icon name="file" />
        <p>{available ? t('invoice.how') : t('invoice.notYet')}</p>
      </div>
      <ErrorText error={error} />
      {done && (
        <p className="small brand-text" role="status">
          {t('invoice.saved')}
        </p>
      )}
      <button className="cta" type="submit" disabled={busy}>
        {t('invoice.save')}
      </button>
    </form>
  );
}

/**
 * Invoice details (D146): a company or other name, an address and a VAT ID printed on the customer's VAT invoices
 * from then on. An invoice already issued never changes. Empty fields mean the customer's name and the booking address.
 */
export function InvoiceDetailsPage() {
  const { t } = useTranslation();
  const api = useApi();
  const load = useCallback(() => api.get<{ billing: BillingDetails; invoicesAvailable: boolean }>('/account/billing'), [api]);
  const { state, reload } = useResource(load);
  return (
    <>
      <AppHeader title={t('invoice.detailsTitle')} back="/profile" />
      <div className="body">
        <ResourceState state={state} reload={reload}>
          {(data) => <DetailsForm saved={data.billing} available={data.invoicesAvailable} />}
        </ResourceState>
      </div>
    </>
  );
}
