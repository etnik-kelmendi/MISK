import { useCallback, useEffect, useRef, useState } from 'react';
import { BulkBar } from './BulkActions';
import { SavedViews } from './SavedViews';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useApi } from '../../api/ApiContext';
import { useMarket } from '../../api/MarketContext';
import {
  ADMIN_TABS,
  type AdminBookingList,
  type AdminBookingListItem,
  type AdminCategory,
  type AdminTab,
  type BookingStatus,
  type PaymentStatus,
  type VisitStatus,
} from '../../api/types';
import { useResource } from '../../api/useResource';
import { Icon } from '../../components/Icon';
import { MenuButton } from '../../components/MenuButton';
import { ResourceState } from '../../components/ResourceState';
import { StatusBadge } from '../../components/StatusBadge';
import { downloadFile, toCsv } from '../../lib/csv';
import { dateTime, euro, zonedParts } from '../../lib/format';
import { toXlsx, XLSX_MIME } from '../../lib/xlsx';
import { usePolling } from '../../lib/usePolling';
import { RECENT_BOOKINGS } from '../../lib/recent';
import { AdminBookingDrawer, REFRESH_MS, type OpenItem } from './AdminBookingDrawer';
import { BoardCard, IssueMarker } from './BoardCard';
import { KANBAN_COLUMNS, kanbanColumn } from './bookingsKanban';

const SEARCH_DELAY_MS = 250;

const VISIT_TONE: Record<VisitStatus, string> = { planned: 'b', skipped: 'grey', completed: 'g', cancelled: 'grey' };
type SubscriptionStatus = 'awaiting_payment' | 'active' | 'past_due' | 'cancelled';

function isTab(value: string | null): value is AdminTab {
  return ADMIN_TABS.some((tab) => tab === value);
}

/** "b:<id>" or "v:<id>" in the address bar keeps the open booking across reloads and shared links. */
export function parseOpen(value: string | null): OpenItem | null {
  const match = value ? /^([bv]):([0-9a-f-]{36})$/i.exec(value) : null;
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { kind: match[1] === 'b' ? 'booking' : 'visit', id: match[2] };
}

export function ItemStatus({ item }: { item: Pick<AdminBookingListItem, 'kind' | 'status'> }) {
  const { t } = useTranslation();
  if (item.kind === 'visit') {
    const status = item.status as VisitStatus;
    return <span className={`badge ${VISIT_TONE[status]}`}>{t(`admin.bookings.visitStatus.${status}`)}</span>;
  }
  return <StatusBadge status={item.status as BookingStatus} />;
}

/** Nothing picked; one shared empty set so it never changes between renders. */
const NONE_PICKED: ReadonlySet<string> = new Set();

export function AdminBookingsPage() {
  const { t } = useTranslation();
  const api = useApi();
  const { timezone } = useMarket();
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: AdminTab = isTab(tabParam) ? tabParam : 'all';
  const q = params.get('q') ?? '';
  const trade = params.get('trade') ?? '';
  const typeParam = params.get('type');
  const type = typeParam === 'booking' || typeParam === 'visit' ? typeParam : '';
  const open = parseOpen(params.get('open'));
  // "View all" is kept in the address, so it survives the automatic refresh and a reload.
  const showAll = params.get('view') === 'all';
  // The board or the list, kept in the address too (no value = the list).
  // "layout=kanban" is the old name of the board and keeps working in old links (D96).
  const layoutParam = params.get('layout');
  const kanban = layoutParam === 'board' || layoutParam === 'kanban';
  const [typed, setTyped] = useState(q);
  const returnFocus = useRef<HTMLElement | null>(null);
  // Bookings picked for a bulk action (D145); another tab, search or filter starts with none picked.
  const pickKey = [tab, q, trade, type].join('|');
  const [pickedFor, setPickedFor] = useState<{ key: string; ids: Set<string> }>(() => ({ key: pickKey, ids: new Set() }));
  const picked = pickedFor.key === pickKey ? pickedFor.ids : NONE_PICKED;
  const setPicked = (ids: Set<string>) => setPickedFor({ key: pickKey, ids });
  const togglePicked = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  const currentFilters = { tab: tab === 'all' ? '' : tab, q, trade, type, layout: kanban ? 'board' : '', view: showAll ? 'all' : '' };
  function applyView(filters: Record<string, string>) {
    setParams(new URLSearchParams(Object.entries(filters).filter(([, v]) => v)), { replace: true });
    setTyped(filters.q ?? '');
  }

  const change = useCallback(
    (next: Record<string, string>) => {
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          for (const [key, value] of Object.entries(next)) {
            if (value) updated.set(key, value);
            else updated.delete(key);
          }
          // Another tab, search or filter starts again with the most recent ten.
          if (['tab', 'q', 'trade', 'type'].some((key) => key in next)) {
            updated.delete('view');
          }
          return updated;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  // Search as the admin types, without a request per key press.
  useEffect(() => {
    const trimmed = typed.trim();
    if (trimmed === q) {
      return;
    }
    const timer = setTimeout(() => change({ q: trimmed }), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed, q, change]);

  const load = useCallback(() => {
    const search = new URLSearchParams({ tab });
    if (q) search.set('q', q);
    if (trade) search.set('trade', trade);
    if (type) search.set('type', type);
    return api.get<AdminBookingList>(`/admin/bookings?${search.toString()}`);
  }, [api, tab, q, trade, type]);
  const { state, reload } = useResource(load);
  usePolling(reload, REFRESH_MS);

  const loadTrades = useCallback(() => api.get<{ categories: AdminCategory[] }>('/admin/catalogue'), [api]);
  const trades = useResource(loadTrades);

  function openItem(item: AdminBookingListItem, from: HTMLElement) {
    returnFocus.current = from;
    change({ open: `${item.kind === 'booking' ? 'b' : 'v'}:${item.id}` });
  }

  const closeItem = useCallback(() => {
    change({ open: '' });
    returnFocus.current?.focus();
  }, [change]);

  function typeLabel(item: AdminBookingListItem) {
    return item.kind === 'booking' ? t('admin.bookings.typeBooking') : t('admin.bookings.typeVisit');
  }

  function statusLabel(item: AdminBookingListItem) {
    return item.kind === 'booking'
      ? t(`status.${item.status as BookingStatus}`)
      : t(`admin.bookings.visitStatus.${item.status as VisitStatus}`);
  }

  function paymentLabel(item: AdminBookingListItem) {
    return item.kind === 'booking'
      ? t(`payment.${item.paymentStatus as PaymentStatus}`)
      : t(`admin.bookings.subscription.${item.paymentStatus as SubscriptionStatus}`);
  }

  /** Every row of the current tab, search and filters, including those beyond the ten shown first. */
  function exportShown(items: AdminBookingListItem[], format: 'csv' | 'xlsx') {
    const columns = [
      'number',
      'date',
      'time',
      'service',
      'trade',
      'type',
      'customer',
      'address',
      'pro',
      'status',
      'value',
      'payment',
    ] as const;
    const rows = items.map((item) => {
      const when = zonedParts(item.startsAt, timezone);
      return [
        item.number,
        when.date,
        when.time,
        item.service,
        item.trade,
        typeLabel(item),
        item.customer,
        `${item.address}, ${item.postcode}`,
        item.pro ?? t('admin.bookings.unassigned'),
        statusLabel(item),
        item.valueCents / 100,
        paymentLabel(item),
      ];
    });
    const now = zonedParts(new Date().toISOString(), timezone);
    const tradeName =
      trade && trades.state.status === 'ready' ? (trades.state.data.categories.find((c) => c.id === trade)?.name ?? trade) : '';
    // What was exported: the tab, search and filters on screen, so the file explains itself later.
    const applied: [string, string][] = [
      [t('admin.bookings.csv.tab'), t(`admin.bookings.tab.${tab}`)],
      [t('admin.bookings.csv.search'), q || t('admin.bookings.csv.none')],
      [t('admin.bookings.csv.tradeFilter'), tradeName || t('admin.bookings.allTrades')],
      [
        t('admin.bookings.csv.typeFilter'),
        type ? t(type === 'booking' ? 'admin.bookings.typeBooking' : 'admin.bookings.typeVisit') : t('admin.bookings.allTypes'),
      ],
      [t('admin.bookings.csv.exported'), `${now.date} ${now.time}`],
      [t('admin.bookings.csv.count'), String(items.length)],
    ];
    // The file name says it too, e.g. misk-bookings-needs-action-gardening-2026-11-11.csv.
    const slug = (text: string) =>
      text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40);
    const parts = [tab === 'all' ? '' : tab.replace('_', '-'), slug(tradeName), type, q ? `search-${slug(q)}` : ''].filter(Boolean);
    const name = { filters: parts.length ? `-${parts.join('-')}` : '', date: now.date };
    const sheet = [...applied, [], columns.map((key) => t(`admin.bookings.csv.${key}`)), ...rows];
    if (format === 'xlsx') {
      // The value stays a real number; the column titles are the row after the header block and the empty row.
      downloadFile(
        t('admin.bookings.exportFileXlsx', name),
        toXlsx(sheet, { sheetName: t('admin.bookings.sheetName'), boldRows: [applied.length + 1] }),
        XLSX_MIME,
      );
      return;
    }
    // In the CSV the value keeps two decimals, e.g. 48.40.
    const csvSheet = sheet.map((row) => row.map((cell) => (typeof cell === 'number' ? cell.toFixed(2) : cell)));
    downloadFile(t('admin.bookings.exportFile', name), toCsv(csvSheet));
  }

  const ready = state.status === 'ready' ? state.data : null;

  return (
    <>
      <div className="page-head">
        <h1>{t('admin.bookings.title')}</h1>
        <div className="page-actions">
          <div className="seg" role="group" aria-label={t('admin.bookings.layoutLabel')}>
            <button type="button" className={kanban ? '' : 'on'} aria-pressed={!kanban} onClick={() => change({ layout: '' })}>
              <Icon name="list" /> {t('admin.bookings.listView')}
            </button>
            <button type="button" className={kanban ? 'on' : ''} aria-pressed={kanban} onClick={() => change({ layout: 'board' })}>
              <Icon name="board" /> {t('admin.bookings.boardView')}
            </button>
          </div>
          <MenuButton
            className="abtn secondary"
            disabled={!ready || ready.bookings.length === 0}
            menuLabel={t('admin.bookings.exportMenu')}
            items={[
              { key: 'csv', label: t('admin.bookings.exportCsv'), onSelect: () => ready && exportShown(ready.bookings, 'csv') },
              { key: 'xlsx', label: t('admin.bookings.exportExcel'), onSelect: () => ready && exportShown(ready.bookings, 'xlsx') },
            ]}
          >
            <Icon name="download" /> {t('admin.bookings.export')} <Icon name="chevD" className="chev" />
          </MenuButton>
        </div>
      </div>

      <div className="seg wrap filter-tabs" role="group" aria-label={t('admin.bookings.tabsLabel')}>
        {ADMIN_TABS.map((key) => (
          <button
            key={key}
            type="button"
            className={key === tab ? 'on' : ''}
            aria-pressed={key === tab}
            onClick={() => change({ tab: key === 'all' ? '' : key })}
          >
            {t('admin.bookings.tabCount', { label: t(`admin.bookings.tab.${key}`), count: ready?.counts[key] ?? 0 })}
          </button>
        ))}
      </div>

      <div className="row gap8 wrap filters">
        <div className="af grow">
          <label htmlFor="booking-search">{t('admin.bookings.search')}</label>
          <input
            id="booking-search"
            type="search"
            maxLength={60}
            placeholder={t('admin.bookings.searchHint')}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
        <div className="af">
          <label htmlFor="trade-filter">{t('admin.bookings.trade')}</label>
          <select id="trade-filter" value={trade} onChange={(event) => change({ trade: event.target.value })}>
            <option value="">{t('admin.bookings.allTrades')}</option>
            {trades.state.status === 'ready' &&
              trades.state.data.categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
          </select>
        </div>
        <div className="af">
          <label htmlFor="type-filter">{t('admin.bookings.type')}</label>
          <select id="type-filter" value={type} onChange={(event) => change({ type: event.target.value })}>
            <option value="">{t('admin.bookings.allTypes')}</option>
            <option value="booking">{t('admin.bookings.typeBooking')}</option>
            <option value="visit">{t('admin.bookings.typeVisit')}</option>
          </select>
        </div>
      </div>

      <SavedViews page="bookings" current={currentFilters} onApply={applyView} />

      {!kanban && ready && (
        <BulkBar
          endpoint="/admin/bookings/bulk"
          selected={[...picked]}
          nameOf={(id) => ready.bookings.find((b) => b.id === id)?.number ?? id}
          onClear={() => setPicked(new Set())}
          onDone={() => {
            setPicked(new Set());
            reload();
          }}
          actions={[
            {
              key: 'restart_search',
              label: t('admin.bulk.restartSearch'),
              question: t('admin.bulk.restartQuestion', { count: picked.size }),
            },
            {
              key: 'cancel',
              label: t('admin.bulk.cancel'),
              question: t('admin.bulk.cancelQuestion', { count: picked.size }),
              danger: true,
              withNote: true,
            },
          ]}
        />
      )}

      <ResourceState state={state} reload={reload}>
        {({ bookings, truncated }) => {
          if (bookings.length === 0) {
            return <p className="panel muted">{t('admin.bookings.none')}</p>;
          }
          const shown = showAll ? bookings : bookings.slice(0, RECENT_BOOKINGS);
          const footer = (
            <>
              {bookings.length > RECENT_BOOKINGS && (
                <div className="row between wrap gap8 view-all">
                  <p className="small muted">
                    {showAll
                      ? t('admin.bookings.showingAll', { count: bookings.length })
                      : t('admin.bookings.showingRecent', { shown: RECENT_BOOKINGS, count: bookings.length })}
                  </p>
                  {showAll ? (
                    <button type="button" className="abtn ghost" onClick={() => change({ view: '' })}>
                      {t('admin.bookings.showRecent', { count: RECENT_BOOKINGS })}
                    </button>
                  ) : (
                    <button type="button" className="abtn" onClick={() => change({ view: 'all' })}>
                      {t('admin.bookings.viewAll', { count: bookings.length })}
                    </button>
                  )}
                </div>
              )}
              {showAll && truncated && <p className="small muted">{t('admin.bookings.truncated', { count: bookings.length })}</p>}
            </>
          );
          if (kanban) {
            return (
              <>
                <div className="kanban">
                  {KANBAN_COLUMNS.map((column) => {
                    const cards = shown.filter((item) => kanbanColumn(item) === column);
                    const needAction = cards.filter((item) => item.tab === 'needs_action').length;
                    const headingId = `kanban-${column}`;
                    return (
                      <section key={column} className={`kcol ${column}`} aria-labelledby={headingId}>
                        <header className="khead">
                          <div className="khead-row">
                            <h2 id={headingId}>
                              <span className="kdot" aria-hidden="true" />
                              {t(`admin.bookings.kanban.${column}`)} <span className="kcount">{cards.length}</span>
                            </h2>
                            {needAction > 0 && (
                              <span className="kneed">{t('admin.bookings.kanban.needAction', { count: needAction })}</span>
                            )}
                          </div>
                          <p className="khint">{t(`admin.bookings.kanban.${column}Hint`)}</p>
                        </header>
                        <div className="kcards">
                          {cards.length === 0 && (
                            <p className="kempty">
                              <Icon name="check" />
                              {t('admin.bookings.kanban.empty')}
                            </p>
                          )}
                          {cards.map((item) => (
                            <BoardCard key={`${item.kind}-${item.id}`} item={item} timezone={timezone} onOpen={openItem} />
                          ))}
                        </div>
                      </section>
                    );
                  })}
                </div>
                {footer}
              </>
            );
          }
          // Only one-off bookings can be picked: plan visits are handled one by one in their panel.
          const pickable = shown.filter((item) => item.kind === 'booking');
          const allPicked = pickable.length > 0 && pickable.every((item) => picked.has(item.id));
          return (
            <div className="panel">
              {/* With every row shown the list scrolls in its panel and keeps its column titles in view (D155). */}
              <div className={showAll ? 'table-wrap long' : 'table-wrap'}>
                <table className="t clickable">
                  <thead>
                    <tr>
                      <th scope="col" className="pick">
                        <input
                          type="checkbox"
                          aria-label={t('admin.bulk.pickAll')}
                          checked={allPicked}
                          disabled={pickable.length === 0}
                          onChange={() => setPicked(allPicked ? new Set() : new Set(pickable.map((item) => item.id)))}
                        />
                      </th>
                      <th scope="col">{t('admin.bookings.number')}</th>
                      <th scope="col">{t('admin.bookings.date')}</th>
                      <th scope="col">{t('admin.bookings.service')}</th>
                      <th scope="col">{t('admin.bookings.customer')}</th>
                      <th scope="col">{t('admin.bookings.pro')}</th>
                      <th scope="col">{t('admin.bookings.status')}</th>
                      <th scope="col" className="num">
                        {t('admin.bookings.price')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((item) => (
                      <tr
                        key={`${item.kind}-${item.id}`}
                        className={item.tab === 'needs_action' ? 'hl' : ''}
                        onClick={(event) => openItem(item, event.currentTarget.querySelector('button') ?? event.currentTarget)}
                      >
                        <td className="pick" onClick={(event) => event.stopPropagation()}>
                          {item.kind === 'booking' && (
                            <input
                              type="checkbox"
                              aria-label={t('admin.bulk.pick', { name: item.number })}
                              checked={picked.has(item.id)}
                              onChange={() => togglePicked(item.id)}
                            />
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="link b"
                            aria-label={t('admin.bookings.open', { number: item.number })}
                            onClick={(event) => {
                              event.stopPropagation();
                              openItem(item, event.currentTarget);
                            }}
                          >
                            {item.number}
                          </button>
                        </td>
                        <td className="nowrap">{dateTime(item.startsAt, timezone)}</td>
                        <td>
                          {item.service}
                          <div className="small muted">
                            {item.trade} · {typeLabel(item)}
                          </div>
                        </td>
                        <td>
                          {item.customer}
                          <div className="small muted">{item.address}</div>
                        </td>
                        <td>{item.pro ?? <span className="unassigned">{t('admin.bookings.unassigned')}</span>}</td>
                        <td>
                          <ItemStatus item={item} />
                          {item.urgent && <div className="badge r">{t('admin.bookings.urgent')}</div>}
                          {/* A reported problem is handled in Support (D126): its marker opens the conversation. */}
                          {item.issueConversationId ? (
                            <div>
                              <IssueMarker item={item}>
                                {t(item.problem ? 'admin.bookings.problem' : 'admin.bookings.proIssue')}
                              </IssueMarker>
                            </div>
                          ) : (
                            <>
                              {item.problem && <div className="small unassigned">{t('admin.bookings.problem')}</div>}
                              {item.proIssue && <div className="small unassigned">{t('admin.bookings.proIssue')}</div>}
                            </>
                          )}
                        </td>
                        <td className="num">{euro(item.valueCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {footer}
            </div>
          );
        }}
      </ResourceState>
      <p className="small muted">{t('admin.bookings.updated')}</p>

      {open && <AdminBookingDrawer item={open} onClose={closeItem} onChanged={reload} />}
    </>
  );
}
