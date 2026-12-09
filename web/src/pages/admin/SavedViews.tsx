import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../api/ApiContext';
import type { SavedView } from '../../api/types';
import { useResource } from '../../api/useResource';
import { ErrorText } from '../../components/ErrorText';
import { useAction } from '../../lib/useAction';

export const VIEW_NAME_MAX = 40;

/** Whether two sets of filters are the same, ignoring order and empty values. */
export function sameFilters(a: Record<string, string>, b: Record<string, string>): boolean {
  const clean = (f: Record<string, string>) =>
    Object.entries(f)
      .filter(([, v]) => v)
      .sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(clean(a)) === JSON.stringify(clean(b));
}

/**
 * Saved views (D145): the member's own named filters of Bookings or Providers, shown as chips above the list. A chip
 * opens its filters; "Save view" names the filters on screen now. Only the member who saved a view sees it.
 */
export function SavedViews({
  page,
  current,
  onApply,
}: {
  page: 'bookings' | 'providers';
  /** The page's filters now, as its web address keeps them. */
  current: Record<string, string>;
  onApply: (filters: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const nameId = useId();
  const load = useCallback(() => api.get<{ views: SavedView[] }>(`/admin/saved-views?page=${page}`), [api, page]);
  const { state, reload } = useResource(load);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [missing, setMissing] = useState(false);
  const save = useAction();
  const nameInput = useRef<HTMLInputElement>(null);
  // The name field takes the focus when it opens, so the member can type at once.
  useEffect(() => {
    if (naming) nameInput.current?.focus();
  }, [naming]);
  const remove = useAction();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setMissing(true);
      return;
    }
    const filters = Object.fromEntries(Object.entries(current).filter(([, v]) => v));
    const done = await save.run(() => api.post('/admin/saved-views', { page, name: name.trim(), filters }));
    if (done !== undefined) {
      setNaming(false);
      setName('');
      reload();
    }
  }

  async function forget(view: SavedView) {
    const done = await remove.run(() => api.delete(`/admin/saved-views/${view.id}`));
    if (done !== undefined) reload();
  }

  const views = state.status === 'ready' ? state.data.views : [];
  return (
    <div className="stack tight">
      <div className="saved-views" role="group" aria-label={t('admin.savedViews.label')}>
        <span className="small muted">{t('admin.savedViews.title')}</span>
        {views.length === 0 && state.status === 'ready' && <span className="small muted">{t('admin.savedViews.none')}</span>}
        {views.map((view) => {
          const on = sameFilters(view.filters, current);
          return (
            <span key={view.id} className={`chip small ${on ? 'on' : ''}`}>
              <button type="button" aria-pressed={on} onClick={() => onApply(view.filters)}>
                {view.name}
              </button>
              <button
                type="button"
                aria-label={t('admin.savedViews.remove', { name: view.name })}
                disabled={remove.busy}
                onClick={() => void forget(view)}
              >
                ×
              </button>
            </span>
          );
        })}
        {!naming && (
          <button type="button" className="abtn ghost small" onClick={() => setNaming(true)}>
            {t('admin.savedViews.save')}
          </button>
        )}
      </div>
      {naming && (
        <form className="row gap8 wrap" onSubmit={submit} noValidate>
          <div className="af">
            <label htmlFor={nameId}>{t('admin.savedViews.name')}</label>
            <input
              id={nameId}
              ref={nameInput}
              maxLength={VIEW_NAME_MAX}
              value={name}
              aria-invalid={missing && !name.trim() ? true : undefined}
              aria-describedby={missing && !name.trim() ? `${nameId}-error` : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {missing && !name.trim() && (
              <span id={`${nameId}-error`} className="error-text small" role="alert">
                {t('admin.savedViews.nameMissing')}
              </span>
            )}
          </div>
          <button type="submit" className="abtn" disabled={save.busy}>
            {t('admin.savedViews.saveNow')}
          </button>
          <button
            type="button"
            className="abtn ghost"
            onClick={() => {
              setNaming(false);
              setMissing(false);
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      )}
      <ErrorText error={save.error ?? remove.error} />
    </div>
  );
}
