import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Zone } from '../../api/types';
import { fakeApi, renderAt, users } from '../../test/harness';

// Leaflet cannot lay out in jsdom: the map is replaced by one button per marker (see test/zoneMapMock).
vi.mock('./settings/ZoneMapView', () => import('../../test/zoneMapMock'));

const user = () => userEvent.setup();

const zones: Zone[] = [
  { code: '10115', name: 'Mitte', lat: 52.53, lng: 13.38, live: true, pros: 4, bookingsPerWeek: 12.5, waiting: 0 },
  { code: '10178', name: 'Alexanderplatz', lat: 52.52, lng: 13.41, live: false, pros: 2, bookingsPerWeek: 0, waiting: 7 },
  { code: '12043', name: 'Neukölln', lat: 52.48, lng: 13.43, live: false, pros: 1, bookingsPerWeek: 0, waiting: 2 },
];

function areaApi(list: Zone[] = zones) {
  const api = fakeApi(users.admin);
  api.on('GET /admin/badges', { body: { applications: 0 } });
  api.on('GET /admin/zones', { body: { zones: list, elsewhere: [{ postcode: '99999', waiting: 3 }] } });
  return api;
}

describe('service area: map and list', () => {
  it('shows every zone on the map with the counts and the elsewhere list', async () => {
    areaApi();
    renderAt('/admin/settings/area');
    expect(await screen.findByTestId('marker-10115')).toBeInTheDocument();
    expect(screen.getByTestId('marker-10178')).toBeInTheDocument();
    expect(screen.getByTestId('marker-12043')).toBeInTheDocument();
    expect(screen.getByText('1 of 3 zones live')).toBeInTheDocument();
    expect(screen.getByText('99999: 3 waiting')).toBeInTheDocument();
  });

  it('puts "Add a zone" right of the map, and the search and the zones under both (D164)', async () => {
    areaApi();
    renderAt('/admin/settings/area');
    const marker = await screen.findByTestId('marker-10115');
    const map = marker.closest('figure') as HTMLElement;
    const form = screen.getByRole('form', { name: 'Add a zone' });
    // Map and form share the top row, the form second.
    expect(map.parentElement).toHaveClass('areagrid');
    expect(form.parentElement).toBe(map.parentElement);
    expect(map.nextElementSibling).toBe(form);
    // The search and the list come after that row.
    const search = screen.getByRole('searchbox', { name: 'Search zones' });
    expect(form.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(map.parentElement?.contains(search)).toBe(false);
    const rows = document.querySelector('.zone-rows');
    expect(rows).not.toBeNull();
    expect(map.parentElement?.contains(rows)).toBe(false);
    expect(search.compareDocumentPosition(rows as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('filters the list by postcode or name and fades the other markers', async () => {
    areaApi();
    renderAt('/admin/settings/area');
    const search = await screen.findByRole('searchbox', { name: 'Search zones' });
    await user().type(search, 'alex');
    expect(screen.getByText(/10178 · Alexanderplatz/)).toBeInTheDocument();
    expect(screen.queryByText(/10115 · Mitte/)).not.toBeInTheDocument();
    expect(screen.getByTestId('marker-10115')).toHaveAttribute('data-dimmed', 'true');
    expect(screen.getByTestId('marker-10178')).toHaveAttribute('data-dimmed', 'false');
    // The count still describes all zones.
    expect(screen.getByText('1 of 3 zones live')).toBeInTheDocument();

    await user().clear(search);
    await user().type(search, '120');
    expect(screen.getByText(/12043 · Neukölln/)).toBeInTheDocument();
    expect(screen.queryByText(/10178 · Alexanderplatz/)).not.toBeInTheDocument();

    await user().clear(search);
    await user().type(search, 'nothing');
    expect(screen.getByText('No zone matches “nothing”.')).toBeInTheDocument();
  });

  it('opens the edit form for a clicked row and highlights it on the map', async () => {
    areaApi();
    renderAt('/admin/settings/area');
    await user().click(await screen.findByRole('button', { name: /10178 · Alexanderplatz/ }));
    expect(screen.getByRole('heading', { name: 'Edit zone 10178' })).toBeInTheDocument();
    expect(screen.getByLabelText('Postcode')).toHaveValue('10178');
    expect(screen.getByLabelText('Postcode')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Area name')).toHaveValue('Alexanderplatz');
    expect(screen.getByLabelText('Area name')).toHaveFocus();
    expect(screen.getByLabelText('Latitude')).toHaveValue('52.52');
    expect(screen.getByLabelText('Longitude')).toHaveValue('13.41');
    expect(screen.getByTestId('marker-10178')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('marker-10115')).toHaveAttribute('data-selected', 'false');
    expect(screen.getByTestId('draft')).toHaveTextContent('52.52|13.41');
  });

  it('opens the edit form for a clicked marker too, and saves the changes', async () => {
    const api = areaApi();
    api.on('PUT /admin/zones/10115', ({ body }) => ({
      body: { zone: { code: '10115', ...(body as object), live: true, pros: 4, bookingsPerWeek: 12.5, waiting: 0 } },
    }));
    renderAt('/admin/settings/area');
    await user().click(await screen.findByTestId('marker-10115'));
    const name = screen.getByLabelText('Area name');
    await user().clear(name);
    await user().type(name, 'Mitte North');
    await user().click(screen.getByRole('button', { name: 'Save zone' }));
    expect(await screen.findByText('Zone 10115 saved.')).toBeInTheDocument();
    expect(api.bodies['PUT /admin/zones/10115']).toEqual({ name: 'Mitte North', lat: 52.53, lng: 13.38 });
    expect(screen.getByRole('heading', { name: 'Add a zone' })).toBeInTheDocument();
  });

  it('cancelling an edit returns to an empty add form', async () => {
    areaApi();
    renderAt('/admin/settings/area');
    await user().click(await screen.findByRole('button', { name: /10115 · Mitte/ }));
    await user().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Add a zone' })).toBeInTheDocument();
    expect(screen.getByLabelText('Postcode')).toHaveValue('');
    expect(screen.getByTestId('marker-10115')).toHaveAttribute('data-selected', 'false');
  });

  it('highlights the marker while its row is hovered', async () => {
    areaApi();
    renderAt('/admin/settings/area');
    const row = await screen.findByRole('button', { name: /10178 · Alexanderplatz/ });
    const u = user();
    await u.hover(row);
    expect(screen.getByTestId('marker-10178')).toHaveAttribute('data-hovered', 'true');
    await u.unhover(row);
    expect(screen.getByTestId('marker-10178')).toHaveAttribute('data-hovered', 'false');
  });

  it('keeps going live and pausing working next to the new row button', async () => {
    const api = areaApi();
    api.on('POST /admin/zones/10178/go-live', { body: { notified: 7 } });
    renderAt('/admin/settings/area');
    await user().click(await screen.findByRole('button', { name: 'Go live in 10178' }));
    expect(await screen.findByText('10178 is live. 7 people waiting were told.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Add a zone' })).toBeInTheDocument();
  });
});

describe('service area: picking the centre on the map', () => {
  it('"Pick on map" then a click on the map fills latitude and longitude, still editable', async () => {
    const api = areaApi();
    api.on('PUT /admin/zones/10179', ({ body }) => ({
      body: { zone: { code: '10179', ...(body as object), live: false, pros: 0, bookingsPerWeek: 0, waiting: 0 } },
    }));
    renderAt('/admin/settings/area');
    const pick = await screen.findByRole('button', { name: 'Pick on map' });
    expect(pick).toHaveAttribute('aria-pressed', 'false');
    await user().click(pick);
    expect(pick).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('zone-map')).toHaveAttribute('data-picking', 'true');
    expect(screen.getByText(/Click the map where the centre/)).toBeInTheDocument();

    await user().click(screen.getByTestId('click-map'));
    expect(screen.getByLabelText('Latitude')).toHaveValue('52.51235');
    expect(screen.getByLabelText('Longitude')).toHaveValue('13.4');
    expect(screen.getByText('Centre set to 52.51235, 13.4.')).toBeInTheDocument();
    expect(screen.getByTestId('zone-map')).toHaveAttribute('data-picking', 'false');
    expect(screen.getByTestId('draft')).toHaveTextContent('52.51235|13.4');

    await user().type(screen.getByLabelText('Postcode'), '10179');
    await user().type(screen.getByLabelText('Area name'), 'Mitte East');
    await user().click(screen.getByRole('button', { name: 'Add zone' }));
    expect(await screen.findByText('Zone 10179 added to the waitlist.')).toBeInTheDocument();
    expect(api.bodies['PUT /admin/zones/10179']).toEqual({ name: 'Mitte East', lat: 52.51235, lng: 13.4 });
  });

  it('typed coordinates move the marker and are still validated', async () => {
    const api = areaApi();
    renderAt('/admin/settings/area');
    await user().type(await screen.findByLabelText('Latitude'), '52.5');
    expect(screen.getByTestId('draft')).toHaveTextContent('52.5|');
    await user().type(screen.getByLabelText('Longitude'), '52.5');
    await user().type(screen.getByLabelText('Postcode'), '10179');
    await user().type(screen.getByLabelText('Area name'), 'Same');
    await user().click(screen.getByRole('button', { name: 'Add zone' }));
    expect(screen.getByLabelText('Longitude')).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  });

  it('a click on a marker while picking does not leave the add form', async () => {
    areaApi();
    renderAt('/admin/settings/area');
    await user().click(await screen.findByRole('button', { name: 'Pick on map' }));
    await user().click(screen.getByTestId('marker-10115'));
    expect(screen.getByRole('heading', { name: 'Add a zone' })).toBeInTheDocument();
  });
});

describe('service area: empty state', () => {
  it('still shows the map and explains how to place the first zone', async () => {
    areaApi([]);
    renderAt('/admin/settings/area');
    expect(await screen.findByText('No zones yet. Add the first postcode below.')).toBeInTheDocument();
    expect(screen.getByText(/The map starts on Berlin/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Map of service zones/ })).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pick on map' })).toBeInTheDocument();
  });
});
