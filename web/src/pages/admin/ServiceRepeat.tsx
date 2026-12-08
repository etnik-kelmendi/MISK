import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../api/ApiContext';
import type { Service } from '../../api/types';
import { ErrorText } from '../../components/ErrorText';
import { monthName } from '../../lib/plans';
import { everyText } from '../../lib/repeat';
import { useAction } from '../../lib/useAction';

/** The shortest and longest repeat interval, as the API checks it (D143). */
export const MIN_REPEAT_DAYS = 7;
export const MAX_REPEAT_DAYS = 365;

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

/** The interval as typed: empty means "never suggested", otherwise a whole number of days in range; null when invalid. */
export function parseRepeatDays(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const days = Number(trimmed);
  return Number.isInteger(days) && days >= MIN_REPEAT_DAYS && days <= MAX_REPEAT_DAYS ? days : undefined;
}

/**
 * How often a service usually repeats and the months it is suggested again in (D143), shown under its name and edited
 * in place. Home's "Book again?" card uses them; without a repeat interval a service is never suggested.
 */
export function ServiceRepeat({ service, onChanged }: { service: Service; onChanged: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const action = useAction();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [days, setDays] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const id = `repeat-${service.id}`;
  const parsed = parseRepeatDays(days);
  const daysProblem = parsed === undefined;
  const seasonProblem = (from === '') !== (to === '');
  const current = service.repeatDays ?? null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (daysProblem || seasonProblem) {
      document.getElementById(daysProblem ? `${id}-days` : `${id}-from`)?.focus();
      return;
    }
    const result = await action.run(() =>
      api.patch(`/admin/services/${service.id}`, {
        repeatDays: parsed,
        seasonFrom: from === '' ? null : Number(from),
        seasonTo: to === '' ? null : Number(to),
      }),
    );
    if (result) {
      setEditing(false);
      setSaved(true);
      onChanged();
    }
  }

  if (!editing) {
    const season =
      service.seasonFrom != null && service.seasonTo != null
        ? t('admin.catalogue.repeat.season', { from: monthName(service.seasonFrom), to: monthName(service.seasonTo) })
        : null;
    return (
      <div className="small muted">
        {current === null
          ? t('admin.catalogue.repeat.none')
          : `${t('admin.catalogue.repeat.every', { every: everyText(t, current) })}${season ? `, ${season}` : ''}`}{' '}
        <button
          type="button"
          className="link"
          aria-label={t('admin.catalogue.repeat.edit', { name: service.name })}
          onClick={() => {
            setDays(current === null ? '' : String(current));
            setFrom(service.seasonFrom == null ? '' : String(service.seasonFrom));
            setTo(service.seasonTo == null ? '' : String(service.seasonTo));
            setSaved(false);
            setEditing(true);
          }}
        >
          {t('common.edit')}
        </button>
        {saved && (
          <span className="small ok block" role="status">
            {t('admin.catalogue.repeat.saved')}
          </span>
        )}
      </div>
    );
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={t('admin.catalogue.repeat.edit', { name: service.name })}>
      <label htmlFor={`${id}-days`} className="small">
        {t('admin.catalogue.repeat.days')}
      </label>
      <input
        id={`${id}-days`}
        inputMode="numeric"
        value={days}
        aria-invalid={daysProblem || undefined}
        aria-describedby={`${id}-hint`}
        onChange={(event) => setDays(event.target.value)}
      />
      <span id={`${id}-hint`} className={daysProblem ? 'error-text small' : 'tiny muted'} role={daysProblem ? 'alert' : undefined}>
        {daysProblem
          ? t('admin.catalogue.repeat.daysInvalid', { min: MIN_REPEAT_DAYS, max: MAX_REPEAT_DAYS })
          : t('admin.catalogue.repeat.hint')}
      </span>
      <div className="row gap8">
        <div className="af">
          <label htmlFor={`${id}-from`} className="small">
            {t('admin.catalogue.repeat.from')}
          </label>
          <select
            id={`${id}-from`}
            value={from}
            aria-invalid={seasonProblem || undefined}
            onChange={(event) => setFrom(event.target.value)}
          >
            <option value="">{t('admin.catalogue.repeat.allYear')}</option>
            {MONTHS.map((month) => (
              <option key={month} value={month}>
                {monthName(month)}
              </option>
            ))}
          </select>
        </div>
        <div className="af">
          <label htmlFor={`${id}-to`} className="small">
            {t('admin.catalogue.repeat.to')}
          </label>
          <select id={`${id}-to`} value={to} aria-invalid={seasonProblem || undefined} onChange={(event) => setTo(event.target.value)}>
            <option value="">{t('admin.catalogue.repeat.allYear')}</option>
            {MONTHS.map((month) => (
              <option key={month} value={month}>
                {monthName(month)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {seasonProblem && (
        <span className="error-text small" role="alert">
          {t('admin.catalogue.repeat.seasonInvalid')}
        </span>
      )}
      <ErrorText error={action.error} />
      <div className="row gap8">
        <button type="button" className="abtn ghost" onClick={() => setEditing(false)}>
          {t('admin.catalogue.cancel')}
        </button>
        <button type="submit" className="abtn" disabled={action.busy}>
          {t('admin.catalogue.repeat.save')}
        </button>
      </div>
    </form>
  );
}
