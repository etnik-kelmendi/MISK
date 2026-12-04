import type { Api } from '../api/client';

/**
 * What this browser can do with push notifications right now. "install_first": an iPhone or iPad where MISK is
 * open in the browser, not from the Home Screen; push works there only once it is added (D134).
 */
export type PushState = 'unsupported' | 'install_first' | 'not_set_up' | 'denied' | 'off' | 'on';

const WORKER_URL = '/sw.js';

function supported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** The parts of navigator and window that tell an iPhone or iPad, and an app opened from the Home Screen. */
export interface DeviceInfo {
  userAgent: string;
  maxTouchPoints: number;
  /** Safari's own flag for a page opened from the Home Screen. */
  standalone?: boolean;
  matchMedia?: (query: string) => { matches: boolean };
}

function currentDevice(): DeviceInfo | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: (navigator as Navigator & { standalone?: boolean }).standalone,
    matchMedia: typeof window.matchMedia === 'function' ? (query) => window.matchMedia(query) : undefined,
  };
}

/**
 * True on an iPhone or iPad (iOS 16.4 and later offer Web Push to Home Screen apps only) when MISK is open in a
 * browser tab. iPads ask for the desktop site and say "Macintosh"; their touch screen gives them away.
 */
export function needsHomeScreen(device: DeviceInfo | null = currentDevice()): boolean {
  if (!device) return false;
  const apple = /iPhone|iPad|iPod/.test(device.userAgent) || (/Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1);
  if (!apple) return false;
  const installed = device.standalone === true || device.matchMedia?.('(display-mode: standalone)').matches === true;
  return !installed;
}

/** Why push cannot be turned on in a browser without it: added to the Home Screen it could, or not at all. */
async function stateWithoutPush(api: Api): Promise<PushState> {
  if (!needsHomeScreen()) return 'unsupported';
  const { publicKey } = await api.get<{ publicKey: string | null }>('/push/key');
  return publicKey ? 'install_first' : 'not_set_up';
}

/** The server's VAPID public key, turned into the bytes the browser asks for. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export async function pushState(api: Api): Promise<PushState> {
  if (!supported()) return stateWithoutPush(api);
  const { publicKey } = await api.get<{ publicKey: string | null }>('/push/key');
  if (!publicKey) return 'not_set_up';
  if (Notification.permission === 'denied') return 'denied';
  const registration = await navigator.serviceWorker.getRegistration(WORKER_URL);
  const subscription = await registration?.pushManager.getSubscription();
  return subscription ? 'on' : 'off';
}

/** Asks the browser for permission and tells MISK where to send this person's notifications. */
export async function turnPushOn(api: Api): Promise<PushState> {
  if (!supported()) return 'unsupported';
  const { publicKey } = await api.get<{ publicKey: string | null }>('/push/key');
  if (!publicKey) return 'not_set_up';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const registration = await navigator.serviceWorker.register(WORKER_URL);
  await navigator.serviceWorker.ready;
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  const json = subscription.toJSON();
  await api.post('/push/subscriptions', {
    endpoint: subscription.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
  });
  return 'on';
}

export async function turnPushOff(api: Api): Promise<PushState> {
  if (!supported()) return 'unsupported';
  const registration = await navigator.serviceWorker.getRegistration(WORKER_URL);
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) {
    await api.post('/push/subscriptions/remove', { endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
  return 'off';
}

/** What the service worker asks an open app before it shows a push about a new job request (D122). */
export interface JobRequestMessage {
  type: 'misk-job-request';
  /** The id of the user the request is for. */
  to: string;
}

/** What the app answers over the port that comes with the question: it shows the request, so no notification. */
export interface JobRequestAnswer {
  handled: true;
}

/** The "offer" part of a push payload (D100, D122), as the service worker receives it. */
export interface PushOffer {
  sound: boolean;
  /** Only on a new job request, not on a job the team gave the pro. */
  request?: true;
  to?: string;
}

/** True when a message from the service worker is the question about a new job request, and well formed. */
export function isJobRequestMessage(data: unknown): data is JobRequestMessage {
  if (typeof data !== 'object' || data === null) return false;
  const message = data as Record<string, unknown>;
  return message.type === 'misk-job-request' && typeof message.to === 'string' && message.to !== '';
}
