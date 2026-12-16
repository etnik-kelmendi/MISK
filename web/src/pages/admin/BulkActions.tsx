import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../api/ApiContext';
import type { BulkOutcome } from '../../api/types';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ErrorText, errorCodeKey } from '../../components/ErrorText';
import { useAction } from '../../lib/useAction';

/** At most this many rows at once, the same as the API (D145). */
export const BULK_MAX = 50;
/** Must match CANCEL_NOTE_MAX in the API (D63). */
const CANCEL_NOTE_MAX = 300;

export interface BulkAction {
  key: string;
  label: string;
  /** What the confirmation asks, with the number of rows. */
  question: string;
  danger?: boolean;
  /** Cancelling bookings takes the same optional note as one booking (D63). */
  withNote?: boolean;
}

/** What happened, in words: how many went through, and each skipped row with its reason. */
export function BulkResult({ outcome, nameOf }: { outcome: BulkOutcome; nameOf: (id: string) => string }) {
  const { t } = useTranslation();
  const skipped = outcome.results.filter((r) => !r.ok);
  return (
    <div className={`stack tight ${skipped.length ? 'info warn' : 'info'}`} role="status">
      <p className="small b">{t('admin.bulk.result', { done: outcome.done, count: outcome.results.length })}</p>
      {skipped.length > 0 && (
        <ul className="small">
          {skipped.map((r) => (
            <li key={r.id}>{t('admin.bulk.skipped', { name: nameOf(r.id), reason: t(`errors.${errorCodeKey(r.error)}`) })}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The bar shown while rows are picked (D145): how many, the actions, and "Clear". Each action asks first, then the API
 * applies it row by row with the same rules as one row and says what it skipped.
 */
export function BulkBar({
  endpoint,
  selected,
  actions,
  nameOf,
  onClear,
  onDone,
}: {
  endpoint: string;
  selected: string[];
  actions: BulkAction[];
  nameOf: (id: string) => string;
  onClear: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const noteId = useId();
  const [confirm, setConfirm] = useState<BulkAction | null>(null);
  const [note, setNote] = useState('');
  const [sendNote, setSendNote] = useState(false);
  const [noteMissing, setNoteMissing] = useState(false);
  const [outcome, setOutcome] = useState<BulkOutcome | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const { run, busy, error } = useAction();
  const tooMany = selected.length > BULK_MAX;

  async function apply(action: BulkAction) {
    if (action.withNote && sendNote && !note.trim()) {
      setNoteMissing(true);
      return;
    }
    const body = {
      action: action.key,
      ids: selected,
      ...(action.withNote ? { note: note.trim() || undefined, sendToCustomer: sendNote } : {}),
    };
    const result = await run(() => api.post<BulkOutcome>(endpoint, body));
    if (result) {
      setConfirm(null);
      setOutcome(result);
      onDone();
    }
  }

  return (
    <div className="stack tight">
      {selected.length > 0 && (
        <div className="bulk-bar" role="region" aria-label={t('admin.bulk.label')}>
          <span className="b small grow">{t('admin.bulk.selected', { count: selected.length })}</span>
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              className={`abtn ${action.danger ? 'danger' : 'secondary'}`}
              aria-haspopup="dialog"
              disabled={tooMany || busy}
              onClick={(event) => {
                setOpener(event.currentTarget);
                setNote('');
                setSendNote(false);
                setNoteMissing(false);
                setOutcome(null);
                setConfirm(action);
              }}
            >
              {action.label}
            </button>
          ))}
          <button type="button" className="abtn ghost" onClick={onClear}>
            {t('admin.bulk.clear')}
          </button>
        </div>
      )}
      {tooMany && (
        <p className="error-text small" role="alert">
          {t('admin.bulk.tooMany', { max: BULK_MAX })}
        </p>
      )}
      {outcome && <BulkResult outcome={outcome} nameOf={nameOf} />}
      {confirm && (
        <ConfirmDialog
          title={confirm.question}
          cancelLabel={t('admin.bulk.keep')}
          confirmLabel={confirm.label}
          busy={busy}
          returnFocusTo={opener}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void apply(confirm)}
        >
          {confirm.withNote && (
            <div className="stack tight">
              <div className="af">
                <label htmlFor={noteId}>{t('admin.booking.cancelNote.label')}</label>
                <textarea
                  id={noteId}
                  rows={3}
                  maxLength={CANCEL_NOTE_MAX}
                  value={note}
                  aria-invalid={noteMissing && !note.trim() ? true : undefined}
                  aria-describedby={noteMissing && !note.trim() ? `${noteId}-error` : `${noteId}-hint`}
                  onChange={(e) => setNote(e.target.value)}
                />
                {noteMissing && !note.trim() ? (
                  <span id={`${noteId}-error`} className="error-text small" role="alert">
                    {t('admin.bulk.noteMissing')}
                  </span>
                ) : (
                  <span id={`${noteId}-hint`} className="hint">
                    {t('admin.booking.cancelNote.hint', { left: CANCEL_NOTE_MAX - note.length })}
                  </span>
                )}
              </div>
              <label className="row gap8 small">
                <input type="checkbox" checked={sendNote} onChange={(e) => setSendNote(e.target.checked)} />
                {t('admin.bulk.sendNote')}
              </label>
              <p className="tiny muted">{t('admin.booking.cancelNote.proNever')}</p>
            </div>
          )}
          <p className="small muted">{t('admin.bulk.oneByOne')}</p>
          <ErrorText error={error} />
        </ConfirmDialog>
      )}
    </div>
  );
}
