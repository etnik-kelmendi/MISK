/**
 * Put on every link inside the app that opens Messages (D113), so its back button knows there is a page of the
 * app to return to. The browser keeps it with the page, also after a reload.
 */
export const OPENED_IN_APP = { openedInApp: true } as const;

/** False when Messages was reached from outside: a push notification, a typed address, or after signing in. */
export function wasOpenedInApp(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'openedInApp' in state && state.openedInApp === true;
}
