/**
 * Team roles and what each may open in the control panel (D35). The server checks every /admin request
 * against this list, so hiding a menu item is never the only protection.
 */
export const ADMIN_ROLES = ['admin', 'operations', 'support', 'finance'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const AREAS = ['overview', 'bookings', 'providers', 'users', 'plans', 'catalogue', 'fees', 'zones', 'notifications', 'team', 'support'] as const;
export type Area = (typeof AREAS)[number];

export const ACCESS: Record<AdminRole, readonly Area[]> = {
  admin: AREAS,
  // Runs the marketplace day to day: jobs, pros, what is sold and where, and the messages.
  operations: ['overview', 'bookings', 'providers', 'users', 'plans', 'catalogue', 'zones', 'notifications', 'support'],
  // Helps customers and pros with their bookings, and answers their messages (D115).
  support: ['overview', 'bookings', 'providers', 'users', 'support'],
  // Money: bookings and refunds, fees, commission and payouts. Since D126 refunds and payment holds of reported problems
  // are made in Support, so Finance opens Support too, for Reported issues only (never "Chat with us").
  finance: ['overview', 'bookings', 'fees', 'support'],
};

/** Longest prefix first, so /admin/team-x never matches /admin/team by accident. */
const PREFIXES: [string, Area][] = (
  [
    ['/admin/overview', 'overview'],
    ['/admin/badges', 'overview'],
    ['/admin/bookings', 'bookings'],
    ['/admin/visits', 'bookings'],
    ['/admin/pros', 'providers'],
    ['/admin/plans', 'plans'],
    ['/admin/catalogue', 'catalogue'],
    ['/admin/categories', 'catalogue'],
    ['/admin/services', 'catalogue'],
    ['/admin/settings', 'fees'],
    ['/admin/postcodes', 'zones'],
    ['/admin/zones', 'zones'],
    ['/admin/notifications', 'notifications'],
    ['/admin/team', 'team'],
    ['/admin/users', 'users'],
    ['/admin/activity', 'team'],
    ['/admin/support', 'support'],
  ] as [string, Area][]
).sort((a, b) => b[0].length - a[0].length);

/** The area an /admin route belongs to; null for routes every team member may use. */
export function areaOf(routeUrl: string): Area | null {
  for (const [prefix, area] of PREFIXES) {
    if (routeUrl === prefix || routeUrl.startsWith(`${prefix}/`) || routeUrl.startsWith(`${prefix}?`)) {
      return area;
    }
  }
  return null;
}

export function canOpen(role: AdminRole | null, area: Area): boolean {
  return role !== null && ACCESS[role].includes(area);
}
