import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useApi } from '../api/ApiContext';
import type { Inbox, InboxMessage, InboxUnread } from '../api/types';
import { useUser } from '../auth/AuthContext';
import { isJobRequestMessage, type JobRequestAnswer } from '../lib/push';
import { usePolling } from '../lib/usePolling';

/** How often the app checks for new messages while it is open. */
export const INBOX_REFRESH_MS = 15_000;
/** Messages already announced in this browser tab, so a reload does not announce them again. */
const ANNOUNCED_KEY = 'misk-announced-messages';
const MAX_REMEMBERED = 200;

interface InboxValue {
  inbox: Inbox | null;
  /** True when the messages could not be loaded the last time. */
  failed: boolean;
  /**
   * Unread messages that arrived and have not been announced or dismissed yet, newest first, except that new job
   * requests come first. On the Jobs page the requests are left out: its cards show them (D122).
   */
  fresh: InboxMessage[];
  dismissFresh: () => void;
  /** Takes the new job requests out of `fresh` and leaves the other messages, e.g. once the pro opened them. */
  dismissJobRequests: () => void;
  /** Counts the new job requests that arrived while the app was open, so the Jobs page can load its cards at once. */
  jobRequestsArrived: number;
  reload: () => void;
  markRead: () => Promise<void>;
}

const InboxContext = createContext<InboxValue | null>(null);

/** The text without the "MISK:" that starts every text message, beginning with a capital letter. */
export function readable(body: string): string {
  const text = body.replace(/^MISK:\s*/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A message the MISK team wrote to this person on the control panel (D87). */
export const isTeamMessage = (message: Pick<InboxMessage, 'kind'>) => message.kind === 'team_message';

/** Where a new job request leads in the app: the Jobs page, which shows it with its card (D122). */
export const JOB_REQUEST_PATH = '/pro';

/**
 * A new job request (D122): the message of a job offered to the pro, which links to the Jobs page. A job the team gave
 * the pro has the same kind but no link, as it has no card to accept.
 */
export const isJobRequest = (message: Pick<InboxMessage, 'kind' | 'link'>) =>
  message.kind === 'job_offer' && message.link === JOB_REQUEST_PATH;

/** A pro has this long to answer a request; an older one has run out and need not be announced while reading Messages. */
const REQUEST_OPEN_MS = 15 * 60_000;
/** What stays to be announced once the person reads their messages: a request still open, which waits on Jobs (D122). */
const stillOpen = (message: InboxMessage) =>
  isJobRequest(message) && Date.now() - new Date(message.createdAt).getTime() < REQUEST_OPEN_MS;

/** True on the Jobs page of the pro app: exactly /pro, with or without a trailing slash, not a job's page. */
export const isJobsPath = (pathname: string) => pathname === JOB_REQUEST_PATH || pathname === `${JOB_REQUEST_PATH}/`;

/** The same messages with the job requests first, each group keeping its order. */
const requestsFirst = (messages: InboxMessage[]) => [...messages.filter(isJobRequest), ...messages.filter((m) => !isJobRequest(m))];

/** What a message says, without the "MISK:" or "MISK team:" it starts with; team messages are labelled instead. */
export function messageText(message: Pick<InboxMessage, 'kind' | 'body'>): string {
  return isTeamMessage(message) ? message.body.replace(/^MISK team:\s*/, '') : readable(message.body);
}

function rememberedIds(): Set<string> {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(ANNOUNCED_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    // Storage can be blocked (private window); announcing again after a reload is harmless.
    return new Set();
  }
}

function remember(ids: Set<string>) {
  try {
    sessionStorage.setItem(ANNOUNCED_KEY, JSON.stringify([...ids].slice(-MAX_REMEMBERED)));
  } catch {
    // See rememberedIds.
  }
}

/**
 * A system notification when the app is in the background and the person allowed notifications. A job request uses the
 * tag of its push notification, so it replaces that one instead of doubling it, and opens the Jobs page when clicked.
 */
function notifySystem(message: InboxMessage, openJobs: () => void) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || document.visibilityState === 'visible') {
      return;
    }
    if (!isJobRequest(message)) {
      new Notification('MISK', { body: readable(message.body), tag: message.id });
      return;
    }
    const notification = new Notification('MISK', { body: readable(message.body), tag: 'misk-offer' });
    notification.onclick = () => {
      notification.close();
      window.focus();
      openJobs();
    };
  } catch (error) {
    // Some browsers only allow notifications from a service worker; the banner still shows.
    console.warn('Could not show a system notification', error);
  }
}

/**
 * Keeps a customer's or pro's messages and the unread count fresh for the tab bar and the Messages page,
 * and notices new ones: a job the team gave a pro, a cancelled job, and so on, so the app can announce
 * them straight away instead of only raising the number on the Messages tab.
 */
export function InboxProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const userId = useUser().id;
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, setFresh] = useState<InboxMessage[]>([]);
  const [jobRequestsArrived, setJobRequestsArrived] = useState(0);
  // False once the provider is gone, so a late answer neither updates it nor marks messages as announced.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const openJobs = useRef(() => {});
  useEffect(() => {
    openJobs.current = () => void navigate(JOB_REQUEST_PATH);
  }, [navigate]);
  const announced = useRef<Set<string> | null>(null);
  // What the loaded list had, so the frequent cheap check knows when the list must be loaded again.
  const loaded = useRef<InboxUnread | null>(null);

  const reload = useCallback(() => {
    api.get<Inbox>('/inbox').then(
      (data) => {
        if (!mounted.current) return;
        setInbox(data);
        setFailed(false);
        loaded.current = { unread: data.unread, newestId: data.messages[0]?.id ?? null };
        announced.current ??= rememberedIds();
        const seen = announced.current;
        // A message already announced shows its newest wording, e.g. in the language the app was just switched to (D131).
        setFresh((current) =>
          current.length === 0 ? current : current.map((m) => data.messages.find((latest) => latest.id === m.id) ?? m),
        );
        const arrived = data.messages.filter((m) => !m.read && !seen.has(m.id));
        if (arrived.length > 0) {
          for (const m of arrived) seen.add(m.id);
          remember(seen);
          setFresh((current) => [...arrived, ...current.filter((m) => !arrived.some((a) => a.id === m.id))]);
          if (arrived.some(isJobRequest)) setJobRequestsArrived((count) => count + 1);
          const newest = requestsFirst(arrived)[0];
          if (newest) notifySystem(newest, () => openJobs.current());
        }
      },
      (error: unknown) => {
        // The badge is a convenience: a failed check is retried on the next poll and shown on the page.
        console.warn('Could not load messages', error);
        setFailed(true);
      },
    );
  }, [api]);

  // While the app is open: only the unread count and newest message, and the whole list only when they changed.
  const check = useCallback(() => {
    api.get<InboxUnread>('/inbox/unread').then(
      (latest) => {
        const known = loaded.current;
        if (!known || known.unread !== latest.unread || known.newestId !== latest.newestId) reload();
      },
      // Retried on the next check; a suspended account is handled by the app as a whole.
      (error: unknown) => console.warn('Could not check for new messages', error),
    );
  }, [api, reload]);

  // Loaded again when the app's language changes, as the API words each message in the app's language (D131).
  const { i18n } = useTranslation();
  const language = i18n.language;
  useEffect(() => reload(), [reload, language]);
  usePolling(check, INBOX_REFRESH_MS);
  // Coming back to the app checks at once, so a job given while it was in the background shows up.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reload]);

  // The push service worker asks an open, visible app whether it shows a new job request itself (D122). The app says
  // yes only when it can: it is on screen and online, signed in as the person the request is for, and the question is
  // well formed and comes from this app's own worker. It then loads the inbox at once, so the banner or the Jobs card
  // appears straight away.
  useEffect(() => {
    const container = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    if (!container || typeof container.addEventListener !== 'function') return;
    const onMessage = (event: MessageEvent) => {
      const question: unknown = event.data;
      if (!isJobRequestMessage(question) || question.to !== userId) return;
      if (event.origin !== '' && event.origin !== window.location.origin) return;
      // Messages on this channel come from a service worker, never from a window or frame.
      if (event.source && !('scriptURL' in event.source)) return;
      const port = event.ports[0];
      if (!port || document.visibilityState !== 'visible' || navigator.onLine === false) return;
      const answer: JobRequestAnswer = { handled: true };
      port.postMessage(answer);
      reload();
    };
    container.addEventListener('message', onMessage);
    // A page only receives the worker's messages once it has started them, as it is not controlled by the worker yet.
    container.startMessages?.();
    return () => container.removeEventListener('message', onMessage);
  }, [userId, reload]);

  // On the Jobs page the cards show the requests (D122): they are not announced there, and once seen they do not come
  // back as a banner after leaving the page. `fresh` leaves them out at once, so the banner never flashes on the way in,
  // and the requests are dropped for good in the same render in which the pro enters or leaves the page.
  const onJobs = isJobsPath(pathname);
  const [wasOnJobs, setWasOnJobs] = useState(onJobs);
  if (onJobs !== wasOnJobs) {
    setWasOnJobs(onJobs);
    setFresh((current) => (current.some(isJobRequest) ? current.filter((m) => !isJobRequest(m)) : current));
  }
  const fresh = useMemo(() => requestsFirst(onJobs ? pending.filter((m) => !isJobRequest(m)) : pending), [pending, onJobs]);

  const dismissFresh = useCallback(() => setFresh([]), []);
  const dismissJobRequests = useCallback(() => setFresh((current) => current.filter((m) => !isJobRequest(m))), []);

  const markRead = useCallback(async () => {
    const keepOpenRequests = () => setFresh((current) => current.filter(stillOpen));
    keepOpenRequests();
    await api.post('/inbox/read');
    keepOpenRequests();
    setInbox((current) => (current ? { messages: current.messages.map((m) => ({ ...m, read: true })), unread: 0 } : current));
    if (loaded.current) loaded.current = { ...loaded.current, unread: 0 };
  }, [api]);

  const value = useMemo(
    () => ({ inbox, failed, fresh, dismissFresh, dismissJobRequests, jobRequestsArrived, reload, markRead }),
    [inbox, failed, fresh, dismissFresh, dismissJobRequests, jobRequestsArrived, reload, markRead],
  );
  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}

export function useInbox(): InboxValue {
  const value = useContext(InboxContext);
  if (!value) {
    throw new Error('useInbox must be used inside InboxProvider');
  }
  return value;
}
