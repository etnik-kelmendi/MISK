import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../api/ApiContext';
import type { Zone } from '../../api/types';
import { useResource } from '../../api/useResource';
import { Icon } from '../../components/Icon';
import { ResourceState } from '../../components/ResourceState';
import { useSave } from './settings/SaveStatus';
import { filterZones, pickedCoordinates, type LatLng } from './settings/zoneMap';
import { MAX_POSTCODE_LENGTH, normalizePostcode } from '../../lib/checks';
import {
  EMPTY_ZONE_INPUT,
  parseCoordinate,
  splitPair,
  zoneProblems,
  zoneToInput,
  type ZoneField,
  type ZoneInput,
  type ZoneProblem,
} from './settings/zoneForm';

// Leaflet is loaded when this page opens, not with the rest of the admin app.
const ZoneMap = lazy(() => import('./settings/ZoneMapView').then((module) => ({ default: module.ZoneMap })));

interface ZonesResponse {
  zones: Zone[];
  elsewhere: { postcode: string; waiting: number }[];
}

function ZoneRow({
  zone,
  selected,
  onEdit,
  onHover,
  onChanged,
}: {
  zone: Zone;
  selected: boolean;
  onEdit: (zone: Zone) => void;
  onHover: (code: string | null) => void;
  onChanged: (notice: string) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const { track } = useSave();
  const [confirm, setConfirm] = useState(false);

  async function goLive() {
    const result = await track(() => api.post<{ notified: number }>(`/admin/zones/${encodeURIComponent(zone.code)}/go-live`));
    if (result) onChanged(t('admin.settings.area.wentLive', { code: zone.code, count: result.notified }));
  }

  async function pause() {
    const result = await track(() => api.post(`/admin/zones/${encodeURIComponent(zone.code)}/pause`));
    setConfirm(false);
    if (result) onChanged(t('admin.settings.area.paused', { code: zone.code }));
  }

  return (
    <li
      className={selected ? 'zone-row selected' : 'zone-row'}
      onMouseEnter={() => onHover(zone.code)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(zone.code)}
      onBlur={() => onHover(null)}
    >
      <div className="srow">
        <button
          type="button"
          className="zone-pick"
          aria-pressed={selected}
          title={t('admin.settings.area.editHint', { code: zone.code })}
          onClick={() => onEdit(zone)}
        >
          <span className="sl">
            {zone.code} · {zone.name}{' '}
            <span className={`badge ${zone.live ? 'g' : 'a'}`}>
              {zone.live ? t('admin.settings.area.live') : t('admin.settings.area.waitlist')}
            </span>
          </span>
          <span className="sd">
            {zone.live
              ? t('admin.settings.area.liveStats', { pros: zone.pros, bookings: zone.bookingsPerWeek })
              : t('admin.settings.area.waitStats', { waiting: zone.waiting, pros: zone.pros })}
          </span>
        </button>
        {zone.live ? (
          <button
            type="button"
            className="abtn ghost"
            aria-label={t('admin.settings.area.pauseLabel', { code: zone.code })}
            aria-expanded={confirm}
            onClick={() => setConfirm(true)}
          >
            {t('admin.settings.area.pause')}
          </button>
        ) : (
          <button
            type="button"
            className="abtn"
            aria-label={t('admin.settings.area.goLiveLabel', { code: zone.code })}
            onClick={() => void goLive()}
          >
            {t('admin.settings.area.goLive')}
          </button>
        )}
      </div>
      {confirm && (
        <div role="alertdialog" aria-labelledby={`pause-${zone.code}`} className="confirm stack">
          <p id={`pause-${zone.code}`}>{t('admin.settings.area.pauseConfirm', { code: zone.code })}</p>
          <div className="row gap8">
            <button type="button" className="abtn ghost" onClick={() => setConfirm(false)}>
              {t('admin.settings.area.keep')}
            </button>
            <button type="button" className="abtn danger" onClick={() => void pause()}>
              {t('admin.settings.area.pauseYes')}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Adds a zone, or edits the one chosen in the list or on the map (D154). The fields are owned by the page so the map can fill them. */
function ZoneForm({
  zones,
  values,
  setValues,
  editing,
  picking,
  setPicking,
  note,
  focusRequest,
  onSaved,
  onCancel,
}: {
  zones: Zone[];
  values: ZoneInput;
  setValues: (update: (current: ZoneInput) => ZoneInput) => void;
  /** The postcode being edited, or null when adding. */
  editing: string | null;
  picking: boolean;
  setPicking: (picking: boolean) => void;
  /** What the last pick on the map set, read out to screen readers. */
  note: string | null;
  focusRequest: number;
  onSaved: (code: string, notice: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const { track } = useSave();
  // Problems show once a save was tried for this zone; choosing another zone starts clean.
  const formKey = editing ?? '';
  const [shownKey, setShownKey] = useState<string | null>(null);
  const shown = shownKey === formKey;
  const problems = zoneProblems(values, zones);
  const problemOf = (field: ZoneField) => problems.find((p) => p.field === field);

  // Choosing a zone to edit puts the cursor in its name.
  useEffect(() => {
    if (focusRequest === 0) return;
    const name = document.getElementById('zone-name');
    name?.focus();
    name?.scrollIntoView?.({ block: 'nearest' });
  }, [focusRequest]);

  const message = (problem: ZoneProblem) =>
    problem.key === 'sameAsZone'
      ? t('admin.settings.area.errors.sameAsZone', { code: problem.nearest })
      : t(`admin.settings.area.errors.${problem.key}`);

  const set = (field: ZoneField, value: string) => setValues((current) => ({ ...current, [field]: value }));

  // A map copies "52.5200, 13.4050" as one text; pasted into either field it fills both.
  function pasteCoordinates(event: ClipboardEvent<HTMLInputElement>) {
    const pair = splitPair(event.clipboardData.getData('text'));
    if (!pair) return;
    event.preventDefault();
    setValues((current) => ({ ...current, ...pair }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShownKey(formKey);
    const first = problems[0];
    if (first) {
      // The cursor goes to the first field to fix (D42).
      document.getElementById(`zone-${first.field}`)?.focus();
      return;
    }
    const lat = parseCoordinate(values.lat);
    const lng = parseCoordinate(values.lng);
    if (lat === null || lng === null) return;
    const code = normalizePostcode(values.code);
    const result = await track(() =>
      api.put<{ zone: Zone }>(`/admin/zones/${encodeURIComponent(code)}`, { name: values.name.trim(), lat, lng }),
    );
    if (result) {
      setShownKey(null);
      onSaved(result.zone.code, t(editing ? 'admin.settings.area.saved' : 'admin.settings.area.added', { code: result.zone.code }));
    }
  }

  const field = (id: ZoneField, input: (invalid: boolean, describedBy: string | undefined) => ReactNode, grow = false) => {
    const problem = shown ? problemOf(id) : undefined;
    return (
      <div className={grow ? 'af grow' : 'af'}>
        <label htmlFor={`zone-${id}`}>{t(`admin.settings.area.${id}`)}</label>
        {input(Boolean(problem), problem ? `zone-${id}-error` : undefined)}
        {problem && (
          <span id={`zone-${id}-error`} className="error-text small" role="alert">
            {message(problem)}
          </span>
        )}
      </div>
    );
  };

  const coordinate = (id: 'lat' | 'lng', placeholder: string) =>
    field(id, (invalid, describedBy) => (
      <input
        id={`zone-${id}`}
        inputMode="decimal"
        autoComplete="off"
        maxLength={20}
        placeholder={placeholder}
        value={values[id]}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        onPaste={pasteCoordinates}
        onChange={(e) => set(id, e.target.value)}
      />
    ));

  return (
    <form className="zone-side stack" onSubmit={submit} noValidate aria-labelledby="add-zone-heading" id="zone-form">
      <div className="panel-title">
        <h3 id="add-zone-heading">{editing ? t('admin.settings.area.editTitle', { code: editing }) : t('admin.settings.area.add')}</h3>
        {editing && (
          <button type="button" className="abtn ghost" onClick={onCancel}>
            {t('admin.settings.area.cancelEdit')}
          </button>
        )}
      </div>
      <p className="small muted">{editing ? t('admin.settings.area.editHintText') : t('admin.settings.area.addHint')}</p>
      <div className="row gap8 wrap filters zone-form">
        {field('code', (invalid, describedBy) => (
          <input
            id="zone-code"
            maxLength={MAX_POSTCODE_LENGTH + 4}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            // Another postcode is another zone, so an existing zone's postcode is fixed.
            readOnly={editing !== null}
            value={values.code}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            onChange={(e) => set('code', e.target.value)}
          />
        ))}
        {field(
          'name',
          (invalid, describedBy) => (
            <input
              id="zone-name"
              maxLength={80}
              value={values.name}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              onChange={(e) => set('name', e.target.value)}
            />
          ),
          true,
        )}
        {coordinate('lat', '52.5200')}
        {coordinate('lng', '13.4050')}
        <button type="button" className={picking ? 'abtn' : 'abtn ghost'} aria-pressed={picking} onClick={() => setPicking(!picking)}>
          <Icon name="pin" /> {t('admin.settings.area.pickOnMap')}
        </button>
        <button type="submit" className="abtn">
          {editing ? t('admin.settings.area.saveButton') : t('admin.settings.area.addButton')}
        </button>
      </div>
      {picking && <p className="small zone-pick-hint">{t('admin.settings.area.pickHint')}</p>}
      <p className="small muted" role="status">
        {note}
      </p>
      <p className="small muted">{t('admin.settings.area.coordsHint')}</p>
    </form>
  );
}

/** Settings → Service area. */
export function AreasPage() {
  const { t } = useTranslation();
  const api = useApi();
  const load = useCallback(() => api.get<ZonesResponse>('/admin/zones'), [api]);
  const { state, reload } = useResource(load);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [values, setValues] = useState<ZoneInput>(EMPTY_ZONE_INPUT);
  const [picking, setPicking] = useState(false);
  const [pickNote, setPickNote] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const mapPanel = useRef<HTMLDivElement>(null);
  const zones = useMemo(() => (state.status === 'ready' ? state.data.zones : []), [state]);

  const changed = (message: string) => {
    setNotice(message);
    reload();
  };

  function edit(zone: Zone) {
    setSelected(zone.code);
    setEditing(zone.code);
    setValues(zoneToInput(zone));
    setPicking(false);
    setPickNote(null);
    setFocusRequest((n) => n + 1);
  }

  function stopEditing() {
    setSelected(null);
    setEditing(null);
    setValues(EMPTY_ZONE_INPUT);
    setPicking(false);
    setPickNote(null);
  }

  function choosePicking(next: boolean) {
    setPicking(next);
    // On a phone the map is above the list: bring it into view.
    if (next) mapPanel.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }

  function pick(point: LatLng) {
    const coordinates = pickedCoordinates(point);
    setValues((current) => ({ ...current, ...coordinates }));
    setPickNote(t('admin.settings.area.picked', coordinates));
    // One click sets the centre; the marker can still be dragged, and the fields typed in.
    setPicking(false);
  }

  const visible = useMemo(() => filterZones(zones, query), [zones, query]);
  const dimmed = useMemo(() => new Set(zones.filter((z) => !visible.includes(z)).map((z) => z.code)), [zones, visible]);
  const stateText = (zone: { live: boolean }) => (zone.live ? t('admin.settings.area.live') : t('admin.settings.area.waitlist'));
  const byCode = (code: string) => zones.find((z) => z.code === code);

  return (
    <div className="stack">
      {notice && (
        <p className="note" role="status">
          {notice}
        </p>
      )}
      <ResourceState state={state} reload={reload}>
        {({ elsewhere }) => (
          <>
            <section className="panel stack" aria-labelledby="zones-heading">
              <div className="panel-title">
                <h2 id="zones-heading">{t('admin.settings.area.zones')}</h2>
                {zones.length > 0 && (
                  <span className="small muted">
                    {t('admin.settings.area.liveCount', { live: zones.filter((z) => z.live).length, total: zones.length })}
                  </span>
                )}
              </div>
              <div className="areagrid">
                <figure className="zone-map" ref={mapPanel}>
                  <Suspense fallback={<div className="zone-map-canvas" aria-busy="true" />}>
                    <ZoneMap
                      zones={zones}
                      dimmed={dimmed}
                      selected={selected}
                      hovered={hovered}
                      onSelect={(code) => {
                        const zone = byCode(code);
                        if (zone && !picking) edit(zone);
                      }}
                      onHover={setHovered}
                      picking={picking}
                      onPick={pick}
                      draft={values}
                      label={t('admin.settings.area.mapLabel')}
                      markerLabel={(zone) =>
                        t('admin.settings.area.markerLabel', { code: zone.code, name: zone.name, state: stateText(zone) })
                      }
                      tooltipLines={(zone) => {
                        const full = byCode(zone.code);
                        return [
                          `${zone.code} · ${zone.name}`,
                          stateText(zone),
                          ...(full && (full.waiting > 0 || !full.live)
                            ? [t('admin.settings.area.tooltipWaiting', { count: full.waiting })]
                            : []),
                        ];
                      }}
                      draftLabel={t('admin.settings.area.draftLabel')}
                    />
                  </Suspense>
                  <figcaption className="map-legend">
                    <span>
                      <i className="live" aria-hidden="true" />
                      {t('admin.settings.area.legendLive')}
                    </span>
                    <span>
                      <i className="waiting" aria-hidden="true" />
                      {t('admin.settings.area.legendWaitlist')}
                    </span>
                  </figcaption>
                </figure>
                {/* Add or edit a zone right of the map (D164); the zones themselves are listed under both. */}
                <ZoneForm
                  zones={zones}
                  values={values}
                  setValues={setValues}
                  editing={editing}
                  picking={picking}
                  setPicking={choosePicking}
                  note={pickNote}
                  focusRequest={focusRequest}
                  onSaved={(code, message) => {
                    setValues(EMPTY_ZONE_INPUT);
                    setEditing(null);
                    setPickNote(null);
                    setSelected(code);
                    changed(message);
                  }}
                  onCancel={stopEditing}
                />
              </div>
              {zones.length > 0 && (
                <div className="af zone-search">
                  <label htmlFor="zone-search">{t('admin.settings.area.search')}</label>
                  <input
                    id="zone-search"
                    type="search"
                    placeholder={t('admin.settings.area.searchPlaceholder')}
                    autoComplete="off"
                    maxLength={40}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              )}
              <div className="stack zone-list">
                {zones.length === 0 ? (
                  <div className="empty-state">
                    <p className="muted">{t('admin.settings.area.none')}</p>
                    <p className="small muted">{t('admin.settings.area.emptyMapHint')}</p>
                  </div>
                ) : visible.length === 0 ? (
                  <p className="muted" role="status">
                    {t('admin.settings.area.noMatch', { query: query.trim() })}
                  </p>
                ) : (
                  <ul className="zone-rows">
                    {visible.map((zone) => (
                      <ZoneRow
                        key={zone.code}
                        zone={zone}
                        selected={zone.code === selected}
                        onEdit={edit}
                        onHover={setHovered}
                        onChanged={changed}
                      />
                    ))}
                  </ul>
                )}
              </div>
              <div className="info">
                <Icon name="pin" />
                <div>{t('admin.settings.area.waitlistNote')}</div>
              </div>
            </section>
            {elsewhere.length > 0 && (
              <section className="panel stack" aria-labelledby="elsewhere-heading">
                <h2 id="elsewhere-heading">{t('admin.settings.area.elsewhere')}</h2>
                <ul className="history">
                  {elsewhere.map((row) => (
                    <li key={row.postcode}>{t('admin.settings.area.elsewhereLine', { postcode: row.postcode, count: row.waiting })}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </ResourceState>
    </div>
  );
}
