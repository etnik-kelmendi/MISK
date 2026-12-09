import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import type { SocialProviders, User } from '../api/types';
import { useResource } from '../api/useResource';
import { ErrorText } from '../components/ErrorText';
import { useAuth } from './AuthContext';

/**
 * "Continue with Google" and "Continue with Apple" (D147). Each shows only when the API has its client ID. The
 * provider's own script signs the person in and gives an ID token carrying a one-time nonce from the API; the API
 * checks the token and starts the session like any other sign-in.
 */
export const GOOGLE_SCRIPT = 'https://accounts.google.com/gsi/client';
export const APPLE_SCRIPT = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';

interface GoogleId {
  initialize(options: { client_id: string; nonce: string; callback: (response: { credential?: string }) => void; ux_mode?: 'popup' }): void;
  renderButton(element: HTMLElement, options: Record<string, string | number>): void;
}
interface AppleAuth {
  init(options: { clientId: string; scope: string; redirectURI: string; usePopup: boolean; nonce: string }): void;
  signIn(): Promise<{ authorization: { id_token: string }; user?: { name?: { firstName?: string; lastName?: string } } }>;
}
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } };
    AppleID?: { auth: AppleAuth };
  }
}

const loading = new Map<string, Promise<void>>();

/** Adds a provider's script once; later calls wait for the same load. */
export function loadScript(src: string): Promise<void> {
  const known = loading.get(src);
  if (known) return known;
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading.delete(src);
      script.remove();
      reject(new Error(`Could not load ${src}`));
    };
    document.head.appendChild(script);
  });
  loading.set(src, promise);
  return promise;
}

/** The cancel of the provider's own window is not a failure. */
const closedByPerson = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'error' in error &&
  ['popup_closed_by_user', 'user_cancelled_authorize'].includes(String((error as { error: unknown }).error));

function GoogleButton({
  clientId,
  onToken,
  onFailed,
}: {
  clientId: string;
  onToken: (idToken: string) => Promise<boolean>;
  onFailed: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const slot = useRef<HTMLDivElement>(null);
  // Each try uses up its nonce, so the button is set up again after a failed one.
  const [round, setRound] = useState(0);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let stopped = false;
    void (async () => {
      try {
        await loadScript(GOOGLE_SCRIPT);
        const { nonce } = await api.post<{ nonce: string }>('/auth/social/nonce');
        const google = window.google?.accounts.id;
        if (stopped || !google || !slot.current) return;
        google.initialize({
          client_id: clientId,
          nonce,
          ux_mode: 'popup',
          callback: (response) => {
            if (!response.credential) return;
            void onToken(response.credential).then((ok) => {
              if (!ok) setRound((n) => n + 1);
            });
          },
        });
        google.renderButton(slot.current, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'continue_with',
          shape: 'rectangular',
          width: 320,
          locale: i18n.language,
        });
      } catch (error) {
        if (!stopped) {
          setUnavailable(true);
          onFailed(error);
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [api, clientId, onToken, onFailed, round, i18n.language]);

  if (unavailable) return null;
  return <div className="google-slot" ref={slot} aria-label={t('signIn.social.google')} />;
}

function AppleButton({
  config,
  onToken,
  onFailed,
}: {
  config: NonNullable<SocialProviders['apple']>;
  onToken: (idToken: string, name?: { firstName?: string; lastName?: string }) => Promise<boolean>;
  onFailed: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    try {
      await loadScript(APPLE_SCRIPT);
      const { nonce } = await api.post<{ nonce: string }>('/auth/social/nonce');
      const apple = window.AppleID?.auth;
      if (!apple) throw new Error('Apple sign-in did not load');
      apple.init({ clientId: config.clientId, scope: 'name email', redirectURI: config.redirectUri, usePopup: true, nonce });
      const result = await apple.signIn();
      // Apple gives the name only the first time, and only to this page.
      await onToken(result.authorization.id_token, result.user?.name);
    } catch (error) {
      if (!closedByPerson(error)) onFailed(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" className="apple-btn" disabled={busy} onClick={() => void start()}>
      <svg aria-hidden="true" width="16" height="18" viewBox="0 0 16 18" fill="currentColor">
        <path d="M13.2 9.6c0-2 1.7-3 1.8-3.1-1-1.4-2.5-1.6-3-1.7-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.8-2.8-.7C4.6 4.9 3.3 5.7 2.6 7c-1.5 2.6-.4 6.4 1 8.5.7 1 1.5 2.1 2.6 2.1 1 0 1.4-.7 2.7-.7s1.6.7 2.7.6c1.1 0 1.8-1 2.5-2 .8-1.2 1.1-2.3 1.1-2.4 0 0-2-.8-2-3.5zM11.1 3.5c.6-.7 1-1.7.9-2.7-.9 0-1.9.6-2.5 1.3-.6.6-1 1.6-.9 2.6 1 .1 1.9-.5 2.5-1.2z" />
      </svg>
      {busy ? t('common.checking') : t('signIn.social.apple')}
    </button>
  );
}

export function SocialSignIn() {
  const { t } = useTranslation();
  const api = useApi();
  const { setUser } = useAuth();
  const load = useCallback(() => api.get<SocialProviders>('/auth/social/providers'), [api]);
  const { state } = useResource(load);
  const [error, setError] = useState<unknown>(null);

  const signInWith = useCallback(
    async (provider: 'google' | 'apple', idToken: string, name?: { firstName?: string; lastName?: string }): Promise<boolean> => {
      setError(null);
      try {
        const body = {
          idToken,
          ...(name?.firstName ? { firstName: name.firstName } : {}),
          ...(name?.lastName ? { lastName: name.lastName } : {}),
        };
        const result = await api.post<{ user: User }>(`/auth/social/${provider}`, body);
        setUser(result.user);
        return true;
      } catch (caught) {
        setError(caught);
        return false;
      }
    },
    [api, setUser],
  );
  const onGoogle = useCallback((idToken: string) => signInWith('google', idToken), [signInWith]);
  const onApple = useCallback(
    (idToken: string, name?: { firstName?: string; lastName?: string }) => signInWith('apple', idToken, name),
    [signInWith],
  );
  const onFailed = useCallback((caught: unknown) => {
    if (!(caught instanceof ApiError)) console.error('Social sign-in could not start', caught);
    setError(caught instanceof ApiError ? caught : new ApiError(0, 'social_sign_in_unavailable'));
  }, []);

  if (state.status !== 'ready' || (!state.data.google && !state.data.apple)) return null;
  return (
    <div className="social-signin">
      {state.data.google && <GoogleButton clientId={state.data.google.clientId} onToken={onGoogle} onFailed={onFailed} />}
      {state.data.apple && <AppleButton config={state.data.apple} onToken={onApple} onFailed={onFailed} />}
      <ErrorText error={error} />
      <p className="or">{t('signIn.social.or')}</p>
    </div>
  );
}
