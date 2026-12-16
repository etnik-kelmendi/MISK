import { act, render } from '@testing-library/react';
import { ZoneMap, type ZoneMapProps } from './ZoneMapView';

// Leaflet cannot measure or paint in jsdom, but it must create the map, one focusable marker per zone, the
// attribution and the draggable centre marker without throwing.
function props(overrides: Partial<ZoneMapProps> = {}): ZoneMapProps {
  return {
    zones: [
      { code: '10115', name: 'Mitte', lat: 52.53, lng: 13.38, live: true },
      { code: '10178', name: 'Alexanderplatz', lat: 52.52, lng: 13.41, live: false },
    ],
    dimmed: new Set(['10178']),
    selected: '10115',
    hovered: null,
    onSelect: vi.fn(),
    onHover: vi.fn(),
    picking: false,
    onPick: vi.fn(),
    draft: { lat: '', lng: '' },
    label: 'Map of service zones',
    markerLabel: (zone) => `${zone.code} ${zone.name}`,
    tooltipLines: (zone) => [zone.code, zone.live ? 'Live' : 'Waitlist'],
    draftLabel: 'Centre',
    ...overrides,
  };
}

describe('ZoneMap in jsdom', () => {
  it('draws labelled, focusable markers coloured by state, with the OpenStreetMap attribution', () => {
    const { container, getByRole } = render(<ZoneMap {...props()} />);
    expect(getByRole('region', { name: 'Map of service zones' })).toBeInTheDocument();
    const pins = container.querySelectorAll('.zone-pin-wrap');
    expect(pins).toHaveLength(2);
    expect(pins[0]).toHaveClass('live', 'selected');
    expect(pins[0]).toHaveAttribute('tabindex', '0');
    expect(pins[0]).toHaveAttribute('title', '10115 Mitte');
    expect(pins[0]?.textContent).toBe('10115');
    expect(pins[1]).toHaveClass('waiting', 'dimmed');
    expect(container.querySelector('.leaflet-control-attribution')?.textContent).toContain('OpenStreetMap');
  });

  it('selects a zone from its marker and tracks picking and the draft marker', () => {
    const onSelect = vi.fn();
    const { container, rerender } = render(<ZoneMap {...props({ onSelect })} />);
    act(() => {
      (container.querySelector('.zone-pin-wrap') as HTMLElement).click();
    });
    expect(onSelect).toHaveBeenCalledWith('10115');
    expect(container.querySelector('.zone-draft')).toBeNull();

    rerender(<ZoneMap {...props({ onSelect, picking: true, draft: { lat: '52.5', lng: '13.4' } })} />);
    expect(container.querySelector('.zone-draft')).not.toBeNull();
    expect(container.querySelector('.zone-map-canvas')).toHaveClass('picking');

    rerender(<ZoneMap {...props({ onSelect, draft: { lat: 'x', lng: '' } })} />);
    expect(container.querySelector('.zone-draft')).toBeNull();
  });

  it('shows no markers and no errors without zones', () => {
    const { container } = render(<ZoneMap {...props({ zones: [], selected: null, dimmed: new Set() })} />);
    expect(container.querySelectorAll('.zone-pin-wrap')).toHaveLength(0);
  });
});
