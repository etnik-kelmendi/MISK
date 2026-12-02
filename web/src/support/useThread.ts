import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import type { SupportMessage, SupportThread } from '../api/types';
import { useApiErrorHandler } from '../api/useResource';
import { CHAT_REFRESH_MS } from '../chat/ChatView';
import { useAction } from '../lib/useAction';
import { usePolling } from '../lib/usePolling';
import { isNewer, mergeMessages } from './messages';

/** The longest message the API takes. */
export const SUPPORT_MESSAGE_MAX = 2000;

type State<T> = { status: 'loading' } | { status: 'error'; missing: boolean } | { status: 'ready'; data: T };

/**
 * One support conversation (D115), for the customer and for the team: its newest messages, earlier ones page by page,
 * and new ones while it is open. What the other side wrote is marked read once it has been loaded and while the tab
 * is visible, and only up to the newest message loaded, so a message arriving meanwhile stays unread.
 */
export function useThread<T extends SupportThread>({
  side,
  path,
  readPath,
  onRead,
}: {
  side: 'customer' | 'team';
  /** The API path of the messages and the one that marks them read. */
  path: string;
  readPath: string;
  /** Called after messages were marked read. Pass a stable function. */
  onRead?: () => void;
}) {
  const api = useApi();
  const handleError = useApiErrorHandler();
  const [state, setState] = useState<State<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const older = useAction();
  // The newest message loaded without a gap before it, the newest of those the other side wrote, and how far it is
  // marked read. A message just sent is shown at once but not counted here: one by the other side may lie before it.
  const cursor = useRef('0');
  const incoming = useRef('0');
  const marked = useRef('0');
  const checking = useRef(false);
  const marking = useRef(false);
  // False once the conversation is left: an answer still under way must not mark read what was never on screen.
  const shown = useRef(false);

  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const take = useCallback(
    (messages: SupportMessage[]) => {
      for (const message of messages) {
        if (isNewer(message.id, cursor.current)) cursor.current = message.id;
        if (message.from !== side && isNewer(message.id, incoming.current)) incoming.current = message.id;
      }
    },
    [side],
  );

  const markRead = useCallback(() => {
    if (!shown.current || document.visibilityState !== 'visible' || marking.current || !isNewer(incoming.current, marked.current)) return;
    const upTo = cursor.current;
    marking.current = true;
    api
      .post(readPath, { upTo })
      .then(
        () => {
          marked.current = upTo;
          onRead?.();
        },
        // Tried again with the next check.
        (error: unknown) => console.warn('Could not mark the conversation as read', error),
      )
      .finally(() => {
        marking.current = false;
      });
  }, [api, readPath, onRead]);

  useEffect(() => {
    let current = true;
    api.get<T>(path).then(
      (data) => {
        if (!current) return;
        take(data.messages);
        marked.current = data.readUpTo;
        setState({ status: 'ready', data });
        markRead();
      },
      (error: unknown) => {
        if (!current) return;
        handleError(error);
        setState({ status: 'error', missing: error instanceof ApiError && (error.status === 404 || error.status === 400) });
      },
    );
    return () => {
      current = false;
    };
  }, [api, path, attempt, take, markRead, handleError]);

  const check = useCallback(() => {
    if (!shown.current || checking.current) return;
    checking.current = true;
    api
      .get<T>(`${path}?after=${cursor.current}`)
      .then(
        (data) => {
          take(data.messages);
          setState((previous) =>
            previous.status === 'ready'
              ? {
                  status: 'ready',
                  data: { ...data, messages: mergeMessages(previous.data.messages, data.messages), hasMore: previous.data.hasMore },
                }
              : previous,
          );
          markRead();
        },
        // The next check tries again; a session that ended is noticed at once.
        handleError,
      )
      .finally(() => {
        checking.current = false;
      });
  }, [api, path, take, markRead, handleError]);

  const ready = state.status === 'ready';
  usePolling(check, CHAT_REFRESH_MS, ready);
  // Coming back to the tab checks at once, and marks read what arrived meanwhile.
  useEffect(() => {
    if (!ready) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [ready, check]);

  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  }, []);

  /** Shows a message this side just sent, and loads what may have arrived before it. */
  const add = useCallback(
    (message: SupportMessage) => {
      setState((previous) =>
        previous.status === 'ready'
          ? { status: 'ready', data: { ...previous.data, messages: mergeMessages(previous.data.messages, [message]) } }
          : previous,
      );
      check();
    },
    [check],
  );

  /** Changes what is shown besides the messages, e.g. a reported issue after the team acted on it (D126). */
  const update = useCallback((edit: (data: T) => T) => {
    setState((previous) => (previous.status === 'ready' ? { status: 'ready', data: edit(previous.data) } : previous));
  }, []);

  const firstId = state.status === 'ready' ? state.data.messages[0]?.id : undefined;
  async function loadOlder() {
    if (!firstId || older.busy) return;
    const page = await older.run(() => api.get<T>(`${path}?before=${firstId}`));
    if (!page) return;
    setState((previous) =>
      previous.status === 'ready'
        ? {
            status: 'ready',
            data: { ...previous.data, messages: mergeMessages(page.messages, previous.data.messages), hasMore: page.hasMore },
          }
        : previous,
    );
  }

  return { state, reload, check, add, update, loadOlder, older };
}
