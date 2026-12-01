/* MISK service worker: shows push notifications from the MISK API and opens the app when tapped. */

/** How long an open, visible app has to say it shows a new job request itself (D122). */
const REQUEST_ANSWER_MS = 500;
/** The message an open app is asked with, and the tag of the notification that is shown only to be closed again. */
const REQUEST_MESSAGE = 'misk-job-request';
const HANDLED_TAG = 'misk-request-handled';

// A new worker takes over at once, so the app and the worker always speak the same language (D122).
self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/** A message can lead to a page of the app, e.g. the chat of a booking (D83). Only paths inside the app. */
function safeUrl(value) {
  return typeof value === 'string' && /^\/[A-Za-z0-9/_-]{0,200}$/.test(value) ? value : '/';
}

/** What a push carried, whatever shape it came in. */
function readPush(data) {
  let message = { title: 'MISK', body: '' };
  try {
    message = { ...message, ...data.json() };
  } catch {
    message.body = data ? data.text() : '';
  }
  return message;
}

/** The "offer" part of a push, or null (D100). */
function offerOf(message) {
  return message.offer && typeof message.offer === 'object' ? message.offer : null;
}

/** A new job request (D122), not a job the team gave the pro: it names the user it is for. */
function isJobRequest(message) {
  const offer = offerOf(message);
  return offer !== null && offer.request === true && typeof offer.to === 'string' && offer.to !== '';
}

/**
 * A job offer (D100) gets its own tag and stays on screen until the pro answers. "Offer sound" off makes it arrive
 * silently; on, the phone plays its normal notification sound (its own settings still decide about silent mode).
 */
function notificationOptions(message, url) {
  const offer = offerOf(message);
  return offer
    ? { body: message.body, tag: 'misk-offer', renotify: true, requireInteraction: true, silent: offer.sound !== true, data: { url } }
    : { body: message.body, tag: 'misk', renotify: true, data: { url } };
}

/** The windows of this app that are on screen right now; only those can show a request to the pro. */
function visibleWindows(windows, origin) {
  return windows.filter((client) => {
    try {
      return client.visibilityState === 'visible' && new URL(client.url).origin === origin;
    } catch {
      return false;
    }
  });
}

/** Asks one window; false when it does not answer "handled" in time, or cannot be asked at all. */
function askWindow(client, to, timeoutMs) {
  return new Promise((resolve) => {
    let channel = null;
    let timer = null;
    const finish = (handled) => {
      if (timer !== null) self.clearTimeout(timer);
      if (channel) {
        channel.port1.onmessage = null;
        channel.port1.close();
      }
      resolve(handled);
    };
    try {
      channel = new self.MessageChannel();
      channel.port1.onmessage = (event) => finish(Boolean(event.data) && event.data.handled === true);
      timer = self.setTimeout(() => finish(false), timeoutMs);
      client.postMessage({ type: REQUEST_MESSAGE, to }, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}

/** True when one of the windows answers that it shows the request itself. */
function anyWindowHandles(windows, to, timeoutMs) {
  if (windows.length === 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    let waiting = windows.length;
    for (const client of windows) {
      askWindow(client, to, timeoutMs).then((handled) => {
        waiting -= 1;
        if (handled) resolve(true);
        else if (waiting === 0) resolve(false);
      });
    }
  });
}

/** Whether an open, visible app shows the request. Any error means "no": a request must never be lost. */
async function appShowsRequest(to) {
  try {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return await anyWindowHandles(visibleWindows(windows, self.location.origin), to, REQUEST_ANSWER_MS);
  } catch {
    return false;
  }
}

/** Safari and iOS Safari: browsers on the WebKit engine, which are not Chromium or Firefox. */
function isWebKit(userAgent) {
  return /AppleWebKit/.test(userAgent) && !/Chrome|Chromium|CriOS|Edg|EdgA|EdgiOS|Firefox|FxiOS|OPR|Android/.test(userAgent);
}

/**
 * The app shows the request, so no notification is needed. Safari takes away the permission of a site whose push does
 * not show a notification, so there one is shown without sound and closed again at once; elsewhere none is shown.
 */
async function hideRequest(message) {
  const userAgent = (self.navigator && self.navigator.userAgent) || '';
  if (!isWebKit(userAgent)) return;
  await self.registration.showNotification(message.title, { body: message.body, tag: HANDLED_TAG, silent: true });
  const shown = await self.registration.getNotifications({ tag: HANDLED_TAG });
  for (const notification of shown) notification.close();
}

async function handlePush(message, url) {
  if (isJobRequest(message) && (await appShowsRequest(message.offer.to))) {
    try {
      await hideRequest(message);
      return;
    } catch {
      // Whatever went wrong, the pro is told rather than left without a notification.
    }
  }
  await self.registration.showNotification(message.title, notificationOptions(message, url));
}

self.addEventListener('push', (event) => {
  const message = readPush(event.data);
  event.waitUntil(handlePush(message, safeUrl(message.url)));
});

/** The window to bring forward: one the person is looking at first, then any that can be focused. */
function pickWindow(windows) {
  const usable = windows.filter((client) => 'focus' in client);
  return usable.find((client) => client.focused) || usable.find((client) => client.visibilityState === 'visible') || usable[0] || null;
}

async function openFromNotification(url) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const open = pickWindow(windows);
  if (!open) return self.clients.openWindow(url);
  try {
    // An open app goes to the page the message is about; without navigate() it is only brought forward.
    if (url !== '/' && 'navigate' in open) {
      const moved = await open.navigate(url);
      return await (moved || open).focus();
    }
    return await open.focus();
  } catch {
    // A window the worker does not control can refuse to be navigated or focused: open the page in a new one.
    return self.clients.openWindow(url);
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = safeUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(openFromNotification(url));
});
