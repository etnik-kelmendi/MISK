import type { ZoneMapProps } from '../pages/admin/settings/ZoneMapView';

/**
 * Stand-in for the Leaflet map in jsdom tests (D154): one button per zone marker, and a button that clicks the
 * map at a fixed point. Use with vi.mock('.../settings/ZoneMapView', () => import('<path>/test/zoneMapMock')).
 */
export const PICKED_POINT = { lat: 52.51234567, lng: 13.4 };

export function ZoneMap({ zones, dimmed, selected, hovered, picking, draft, label, onSelect, onHover, onPick }: ZoneMapProps) {
  return (
    <div role="region" aria-label={label} data-testid="zone-map" data-picking={picking}>
      {zones.map((zone) => (
        <button
          key={zone.code}
          type="button"
          data-testid={`marker-${zone.code}`}
          data-live={zone.live}
          data-dimmed={dimmed.has(zone.code)}
          data-selected={zone.code === selected}
          data-hovered={zone.code === hovered}
          onClick={() => onSelect(zone.code)}
          onMouseEnter={() => onHover(zone.code)}
          onMouseLeave={() => onHover(null)}
        >
          {zone.code}
        </button>
      ))}
      <button type="button" data-testid="click-map" onClick={() => onPick(PICKED_POINT)} />
      <output data-testid="draft">{`${draft.lat}|${draft.lng}`}</output>
    </div>
  );
}
