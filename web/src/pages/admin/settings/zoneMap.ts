/**
 * Pure helpers for the Service area map (D154): where the map starts, which zones a search shows, the
 * colours of live and waitlist zones, and turning a click on the map into the latitude and longitude fields.
 * The map itself (Leaflet, in ZoneMap.tsx) only draws; every decision is made here so it can be tested
 * without a browser.
 */
import { parseCoordinate, type ZoneInput } from './zoneForm';

export interface LatLng {
  lat: number;
  lng: number;
}

/** The zone fields the map needs. */
export interface MapZone extends LatLng {
  code: string;
  name: string;
  live: boolean;
}

/** MISK serves Berlin (D52): the map starts here while there are no zones. */
export const DEFAULT_CENTER: LatLng = { lat: 52.52, lng: 13.405 };
/** A whole city: Berlin fits at this zoom in a normal map. */
export const DEFAULT_ZOOM = 11;
/** One zone alone: a few streets around its centre. */
export const SINGLE_ZONE_ZOOM = 13;
/** The closest the map zooms in when fitting many zones. */
export const MAX_FIT_ZOOM = 14;
/** Pixels kept free around the outer zones. */
export const FIT_PADDING = 36;
/** Five decimals is about a metre: more than a postcode centre needs. */
const COORDINATE_DECIMALS = 5;

export type MapView =
  | { kind: 'empty'; center: LatLng; zoom: number }
  | { kind: 'single'; center: LatLng; zoom: number }
  | { kind: 'bounds'; southWest: LatLng; northEast: LatLng };

/** Where the map should look: the default city with no zones, close on one zone, or a box around all of them. */
export function mapView(zones: LatLng[]): MapView {
  const [first, ...rest] = zones;
  if (!first) return { kind: 'empty', center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM };
  if (rest.length === 0) return { kind: 'single', center: { lat: first.lat, lng: first.lng }, zoom: SINGLE_ZONE_ZOOM };
  const lats = zones.map((z) => z.lat);
  const lngs = zones.map((z) => z.lng);
  const southWest = { lat: Math.min(...lats), lng: Math.min(...lngs) };
  const northEast = { lat: Math.max(...lats), lng: Math.max(...lngs) };
  // Zones that all sit on one point (or the same pair twice) would give an empty box: treat them as one zone.
  if (southWest.lat === northEast.lat && southWest.lng === northEast.lng) {
    return { kind: 'single', center: southWest, zoom: SINGLE_ZONE_ZOOM };
  }
  return { kind: 'bounds', southWest, northEast };
}

/** A key that changes only when the zones' places change, so the map is refitted then and not on every reload. */
export function viewKey(zones: LatLng[]): string {
  return zones.map((z) => `${z.lat},${z.lng}`).join('|');
}

/** Whether a zone matches what the admin typed: part of the postcode (spaces ignored) or of the name. */
export function matchesZone(zone: { code: string; name: string }, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  const squash = (text: string) => text.toLowerCase().replace(/[\s-]+/g, '');
  return squash(zone.code).includes(squash(needle)) || zone.name.toLowerCase().includes(needle);
}

export function filterZones<T extends { code: string; name: string }>(zones: T[], query: string): T[] {
  return zones.filter((zone) => matchesZone(zone, query));
}

export type ZoneTone = 'live' | 'waiting';

export function zoneTone(zone: { live: boolean }): ZoneTone {
  return zone.live ? 'live' : 'waiting';
}

/** The CSS classes of a zone's marker; they carry the colours (index.css), so dark mode and tokens stay in CSS. */
export function markerClasses(zone: { live: boolean }, state: { selected: boolean; hovered: boolean; dimmed: boolean }): string {
  return ['zone-pin', zoneTone(zone), state.selected && 'selected', state.hovered && 'hovered', state.dimmed && 'dimmed']
    .filter(Boolean)
    .join(' ');
}

/** A point clicked or dragged on the map, as the text for the two fields: latitude clamped, longitude wrapped to ±180. */
export function pickedCoordinates(point: LatLng): { lat: string; lng: string } {
  const lat = Math.max(-90, Math.min(90, point.lat));
  const lng = ((((point.lng + 180) % 360) + 360) % 360) - 180;
  const text = (value: number) => String(Number(value.toFixed(COORDINATE_DECIMALS)));
  return { lat: text(lat), lng: text(lng) };
}

/** The point the form's fields describe, or null while either field is not a number on Earth. */
export function draftPoint(values: Pick<ZoneInput, 'lat' | 'lng'>): LatLng | null {
  const lat = parseCoordinate(values.lat);
  const lng = parseCoordinate(values.lng);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

export interface LabelCandidate {
  code: string;
  /** Screen position of the zone's dot, in pixels. */
  x: number;
  y: number;
  /** The selected, hovered or focused zone: its label is always shown. */
  pinned: boolean;
}

const LABEL_CHAR_WIDTH = 7.5;
const LABEL_PADDING = 16;
const LABEL_HEIGHT = 22;
/** The label sits this far above the dot's centre (bottom edge). */
const LABEL_LIFT = 10;
const LABEL_GAP = 3;

/**
 * Which zones get a postcode label at the current zoom (D154). Pinned zones always do; the others, in the order
 * given, only when their label would not touch a label already shown. Dots are always drawn; labels are the
 * part that clutters.
 */
export function visibleLabelCodes(items: LabelCandidate[]): Set<string> {
  const box = (item: LabelCandidate) => {
    const width = item.code.length * LABEL_CHAR_WIDTH + LABEL_PADDING + LABEL_GAP;
    return {
      left: item.x - width / 2,
      right: item.x + width / 2,
      top: item.y - LABEL_LIFT - LABEL_HEIGHT - LABEL_GAP,
      bottom: item.y - LABEL_LIFT,
    };
  };
  const shown: { code: string; rect: ReturnType<typeof box> }[] = [];
  const ordered = [...items.filter((i) => i.pinned), ...items.filter((i) => !i.pinned)];
  for (const item of ordered) {
    const rect = box(item);
    const clash = shown.some(
      (o) => rect.left < o.rect.right && rect.right > o.rect.left && rect.top < o.rect.bottom && rect.bottom > o.rect.top,
    );
    if (item.pinned || !clash) shown.push({ code: item.code, rect });
  }
  return new Set(shown.map((s) => s.code));
}
