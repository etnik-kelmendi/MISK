import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useCallback, useEffect, useRef } from 'react';
import { tileUrlTemplate } from '../../../components/LiveMap';
import {
  FIT_PADDING,
  MAX_FIT_ZOOM,
  draftPoint,
  mapView,
  markerClasses,
  viewKey,
  visibleLabelCodes,
  type LatLng,
  type MapZone,
} from './zoneMap';
import type { ZoneInput } from './zoneForm';

/**
 * The Service area map (D154): OpenStreetMap tiles under one round marker per zone, labelled with its postcode.
 * Only tile requests leave MISK and they carry no customer data. The map is a supplement: everything it shows
 * is also in the zone list, so markers are focusable but nothing needs the map. Leaflet is used directly; the
 * decisions (bounds, colours, coordinates) live in zoneMap.ts.
 */

const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors';
/** A zone is a small dot; its postcode label is shown only where it does not cover another label. */
const PIN_SIZE = 16;
const PIN_HEIGHT = PIN_SIZE;
const DRAFT_SIZE = 24;
const MAX_TILE_ZOOM = 19;

export interface ZoneMapProps {
  zones: MapZone[];
  /** Codes of zones that do not match the search; they fade but stay on the map. */
  dimmed: ReadonlySet<string>;
  selected: string | null;
  hovered: string | null;
  onSelect: (code: string) => void;
  onHover: (code: string | null) => void;
  /** While true a click on the map picks the centre. */
  picking: boolean;
  onPick: (point: LatLng) => void;
  /** The centre typed or picked in the form: shown as a draggable marker. */
  draft: Pick<ZoneInput, 'lat' | 'lng'>;
  label: string;
  /** The marker's accessible name, e.g. "10115 Mitte, live". */
  markerLabel: (zone: MapZone) => string;
  /** Lines of the tooltip: postcode and name, state, waiting. */
  tooltipLines: (zone: MapZone) => string[];
  draftLabel: string;
}

function pinElement(zone: MapZone): HTMLElement {
  const element = document.createElement('span');
  element.className = 'zone-pin-dot';
  const label = document.createElement('span');
  label.className = 'zone-pin-label';
  label.textContent = zone.code;
  element.append(label);
  return element;
}

function tooltipElement(lines: string[]): HTMLElement {
  const element = document.createElement('span');
  lines.forEach((line, index) => {
    const row = document.createElement(index === 0 ? 'strong' : 'span');
    row.textContent = line;
    element.append(row, document.createElement('br'));
  });
  element.lastElementChild?.remove();
  return element;
}

export function ZoneMap(props: ZoneMapProps) {
  const { zones, dimmed, selected, hovered, picking, draft, label } = props;
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const markers = useRef(new Map<string, L.Marker>());
  const draftMarker = useRef<L.Marker | null>(null);
  // The latest callbacks, so the map's listeners are bound once and never go stale.
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  // Create the map once.
  useEffect(() => {
    const element = container.current;
    if (!element) return undefined;
    const view = mapView([]);
    const instance = L.map(element, {
      center: [view.kind === 'empty' ? view.center.lat : 0, view.kind === 'empty' ? view.center.lng : 0],
      zoom: view.kind === 'empty' ? view.zoom : 2,
      // A finger dragging the map would trap the page's scroll on a phone: pinch and the buttons still work.
      dragging: !L.Browser.mobile,
      scrollWheelZoom: false,
      worldCopyJump: true,
    });
    L.tileLayer(tileUrlTemplate(), { attribution: ATTRIBUTION, maxZoom: MAX_TILE_ZOOM }).addTo(instance);
    instance.on('click', (event: L.LeafletMouseEvent) => {
      if (latest.current.picking) latest.current.onPick({ lat: event.latlng.lat, lng: event.latlng.lng });
    });
    const markerStore = markers.current;
    map.current = instance;
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => instance.invalidateSize());
    resize?.observe(element);
    return () => {
      resize?.disconnect();
      instance.remove();
      map.current = null;
      markerStore.clear();
      draftMarker.current = null;
    };
  }, []);

  // One marker per zone.
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const store = markers.current;
    store.forEach((marker) => marker.remove());
    store.clear();
    for (const zone of zones) {
      const marker = L.marker([zone.lat, zone.lng], {
        icon: L.divIcon({
          className: 'zone-pin-wrap',
          html: pinElement(zone),
          iconSize: [PIN_SIZE, PIN_SIZE],
          iconAnchor: [PIN_SIZE / 2, PIN_SIZE / 2],
        }),
        title: latest.current.markerLabel(zone),
        alt: latest.current.markerLabel(zone),
        keyboard: true,
        riseOnHover: true,
      });
      marker.bindTooltip(tooltipElement(latest.current.tooltipLines(zone)), { direction: 'top', offset: [0, -PIN_HEIGHT / 2 - 2] });
      marker.on('click', () => latest.current.onSelect(zone.code));
      marker.on('mouseover', () => latest.current.onHover(zone.code));
      marker.on('mouseout', () => latest.current.onHover(null));
      marker.addTo(instance);
      // Keyboard users reach the marker by Tab: show its tooltip and highlight its row while it has focus.
      const icon = marker.getElement();
      icon?.addEventListener('focus', () => {
        marker.openTooltip();
        latest.current.onHover(zone.code);
      });
      icon?.addEventListener('blur', () => {
        marker.closeTooltip();
        latest.current.onHover(null);
      });
      store.set(zone.code, marker);
    }
  }, [zones]);

  // Labels: a dot always, a postcode only where it fits (visibleLabelCodes). Run after every state or view change.
  const updateLabels = useCallback(() => {
    const instance = map.current;
    if (!instance) return;
    const { selected: pinnedCode, hovered: hoverCode } = latest.current;
    const items = Array.from(markers.current, ([code, marker]) => {
      const point = instance.latLngToContainerPoint(marker.getLatLng());
      return { code, x: point.x, y: point.y, pinned: code === pinnedCode || code === hoverCode };
    });
    const shown = visibleLabelCodes(items);
    markers.current.forEach((marker, code) => marker.getElement()?.classList.toggle('nolabel', !shown.has(code)));
  }, []);

  // Colours and highlight: classes on the marker element, set again whenever the markers or the state change.
  useEffect(() => {
    markers.current.forEach((marker, code) => {
      const zone = zones.find((z) => z.code === code);
      const icon = marker.getElement();
      if (!zone || !icon) return;
      icon.classList.remove('live', 'waiting', 'selected', 'hovered', 'dimmed');
      icon.classList.add(
        ...markerClasses(zone, { selected: code === selected, hovered: code === hovered, dimmed: dimmed.has(code) }).split(' '),
      );
      marker.setZIndexOffset(code === selected ? 1000 : code === hovered ? 500 : 0);
    });
    updateLabels();
  }, [zones, selected, hovered, dimmed, updateLabels]);

  // Fit all zones (with padding) when their places change; before that the map shows Berlin.
  const key = viewKey(zones);
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const view = mapView(zones);
    if (view.kind === 'bounds') {
      instance.fitBounds(
        [
          [view.southWest.lat, view.southWest.lng],
          [view.northEast.lat, view.northEast.lng],
        ],
        { padding: [FIT_PADDING, FIT_PADDING], maxZoom: MAX_FIT_ZOOM, animate: false },
      );
    } else {
      instance.setView([view.center.lat, view.center.lng], view.zoom, { animate: false });
    }
    updateLabels();
    // Only a change of places refits; `zones` is read from the same render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A zone chosen in the list comes into view.
  useEffect(() => {
    const zone = selected ? zones.find((z) => z.code === selected) : undefined;
    const instance = map.current;
    if (zone && instance && !instance.getBounds().contains([zone.lat, zone.lng])) {
      instance.panTo([zone.lat, zone.lng]);
    }
    // Panning follows the choice, not later reloads of the zone list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return undefined;
    instance.on('zoomend moveend resize', updateLabels);
    return () => {
      instance.off('zoomend moveend resize', updateLabels);
    };
  }, [updateLabels]);

  // Picking: the cursor changes and a click sets the centre.
  useEffect(() => {
    container.current?.classList.toggle('picking', picking);
  }, [picking]);

  // The draggable marker for the centre in the form's fields.
  const point = draftPoint(draft);
  const pointLat = point?.lat;
  const pointLng = point?.lng;
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    if (pointLat === undefined || pointLng === undefined) {
      draftMarker.current?.remove();
      draftMarker.current = null;
      return;
    }
    const existing = draftMarker.current;
    if (existing) {
      existing.setLatLng([pointLat, pointLng]);
      return;
    }
    const marker = L.marker([pointLat, pointLng], {
      icon: L.divIcon({
        className: 'zone-draft',
        html: '<span class="zone-draft-dot"></span>',
        iconSize: [DRAFT_SIZE, DRAFT_SIZE],
        iconAnchor: [DRAFT_SIZE / 2, DRAFT_SIZE / 2],
      }),
      draggable: true,
      // The fields are the keyboard way to move it.
      keyboard: false,
      title: latest.current.draftLabel,
      zIndexOffset: 2000,
    });
    marker.on('dragend', () => {
      const moved = marker.getLatLng();
      latest.current.onPick({ lat: moved.lat, lng: moved.lng });
    });
    marker.addTo(instance);
    draftMarker.current = marker;
  }, [pointLat, pointLng]);

  return <div ref={container} className="zone-map-canvas" role="region" aria-label={label} data-testid="zone-map" />;
}
