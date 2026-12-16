import {
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  draftPoint,
  filterZones,
  markerClasses,
  matchesZone,
  mapView,
  pickedCoordinates,
  viewKey,
  visibleLabelCodes,
  zoneTone,
} from './zoneMap';
import { zoneToInput } from './zoneForm';

describe('mapView', () => {
  it('starts on Berlin with no zones', () => {
    expect(mapView([])).toEqual({ kind: 'empty', center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM });
  });

  it('looks closely at a single zone', () => {
    expect(mapView([{ lat: 48.1, lng: 11.5 }])).toEqual({ kind: 'single', center: { lat: 48.1, lng: 11.5 }, zoom: 13 });
  });

  it('treats several zones on one point as one zone', () => {
    expect(
      mapView([
        { lat: 1, lng: 2 },
        { lat: 1, lng: 2 },
      ]).kind,
    ).toBe('single');
  });

  it('boxes all zones, north east above and right of south west', () => {
    expect(
      mapView([
        { lat: 52.6, lng: 13.4 },
        { lat: 52.4, lng: 13.2 },
        { lat: 52.5, lng: 13.6 },
      ]),
    ).toEqual({ kind: 'bounds', southWest: { lat: 52.4, lng: 13.2 }, northEast: { lat: 52.6, lng: 13.6 } });
  });
});

describe('viewKey', () => {
  it('changes when a zone moves or is added, not otherwise', () => {
    const a = [{ lat: 1, lng: 2 }];
    expect(viewKey(a)).toBe(viewKey([{ lat: 1, lng: 2 }]));
    expect(viewKey(a)).not.toBe(viewKey([{ lat: 1, lng: 3 }]));
    expect(viewKey(a)).not.toBe(viewKey([...a, { lat: 5, lng: 6 }]));
  });
});

describe('filtering zones', () => {
  const zones = [
    { code: '10115', name: 'Mitte' },
    { code: '10178', name: 'Alexanderplatz' },
    { code: 'SW1A 1AA', name: 'Westminster' },
  ];

  it('shows everything for an empty search', () => {
    expect(filterZones(zones, '  ')).toHaveLength(3);
  });

  it('matches part of a postcode or of a name, ignoring case', () => {
    expect(filterZones(zones, '101').map((z) => z.code)).toEqual(['10115', '10178']);
    expect(filterZones(zones, 'ALEX').map((z) => z.code)).toEqual(['10178']);
  });

  it('ignores spaces in postcodes', () => {
    expect(matchesZone({ code: 'SW1A 1AA', name: 'Westminster' }, 'sw1a1')).toBe(true);
    expect(matchesZone({ code: 'SW1A 1AA', name: 'Westminster' }, 'sw1a 1aa')).toBe(true);
  });

  it('finds nothing for an unknown search', () => {
    expect(filterZones(zones, 'zzz')).toEqual([]);
  });
});

describe('marker look', () => {
  it('tones live and waitlist zones differently', () => {
    expect(zoneTone({ live: true })).toBe('live');
    expect(zoneTone({ live: false })).toBe('waiting');
  });

  it('adds the state classes', () => {
    expect(markerClasses({ live: true }, { selected: false, hovered: false, dimmed: false })).toBe('zone-pin live');
    expect(markerClasses({ live: false }, { selected: true, hovered: true, dimmed: true })).toBe(
      'zone-pin waiting selected hovered dimmed',
    );
  });
});

describe('pickedCoordinates', () => {
  it('rounds to five decimals and drops trailing zeros', () => {
    expect(pickedCoordinates({ lat: 52.520008123, lng: 13.405 })).toEqual({ lat: '52.52001', lng: '13.405' });
  });

  it('keeps the point on Earth when the map is dragged round the world', () => {
    expect(pickedCoordinates({ lat: 95, lng: 190 })).toEqual({ lat: '90', lng: '-170' });
    expect(pickedCoordinates({ lat: -91, lng: -190 })).toEqual({ lat: '-90', lng: '170' });
  });

  it('gives text the zone form accepts', () => {
    const { lat, lng } = pickedCoordinates({ lat: -33.8688, lng: 151.2093 });
    expect(draftPoint({ lat, lng })).toEqual({ lat: -33.8688, lng: 151.2093 });
  });
});

describe('draftPoint', () => {
  it('reads both fields, with a comma as decimal mark', () => {
    expect(draftPoint({ lat: '52,5', lng: '13.4' })).toEqual({ lat: 52.5, lng: 13.4 });
  });

  it('is null while a field is empty, not a number or out of range', () => {
    expect(draftPoint({ lat: '', lng: '13.4' })).toBeNull();
    expect(draftPoint({ lat: 'abc', lng: '13.4' })).toBeNull();
    expect(draftPoint({ lat: '91', lng: '13.4' })).toBeNull();
    expect(draftPoint({ lat: '50', lng: '181' })).toBeNull();
  });
});

describe('zoneToInput', () => {
  it('fills the form from a zone', () => {
    expect(zoneToInput({ code: '10115', name: 'Mitte', lat: 52.53, lng: 13.38 })).toEqual({
      code: '10115',
      name: 'Mitte',
      lat: '52.53',
      lng: '13.38',
    });
  });
});

describe('visibleLabelCodes', () => {
  const at = (code: string, x: number, y: number, pinned = false) => ({ code, x, y, pinned });

  it('shows every label when the zones are far apart', () => {
    expect([...visibleLabelCodes([at('10115', 0, 100), at('10178', 200, 100)])]).toEqual(['10115', '10178']);
  });

  it('hides a label that would cover an earlier one', () => {
    expect([...visibleLabelCodes([at('10115', 100, 100), at('10117', 110, 104), at('12043', 300, 100)])]).toEqual(['10115', '12043']);
  });

  it('always shows the pinned label and makes the others yield to it', () => {
    const shown = visibleLabelCodes([at('10115', 100, 100), at('10117', 110, 104, true)]);
    expect(shown.has('10117')).toBe(true);
    expect(shown.has('10115')).toBe(false);
  });

  it('keeps labels in neighbouring rows apart vertically', () => {
    expect(visibleLabelCodes([at('10115', 100, 100), at('10117', 100, 140)]).size).toBe(2);
  });

  it('handles no zones', () => {
    expect(visibleLabelCodes([]).size).toBe(0);
  });
});
