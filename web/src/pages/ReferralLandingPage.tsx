import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { useApi } from '../api/ApiContext';
import type { ReferralLink } from '../api/types';
import { useResource } from '../api/useResource';
import { useAuth } from '../auth/AuthContext';
import { HOME_OF } from '../auth/RequireRole';
import { Icon } from '../components/Icon';
import { ResourceState } from '../components/ResourceState';
import { euro } from '../lib/format';
import { forgetReferral, rememberReferral } from '../lib/referral';

/**
 * The page a friend's referral link opens, /r/CODE (D140). The code is remembered on this device, so whichever way the
 * person signs up (email, or phone), choosing "customer" afterwards gives them the credit. Someone who already uses
 * MISK is told the link is for new customers; a link that does not work says so and is forgotten.
 */
export function ReferralLandingPage() {
  const { t } = useTranslation();
  const api = useApi();
  const { state: auth } = useAuth();
  const { code = '' } = useParams();
  const load = useCallback(() => api.get<{ link: ReferralLink }>(`/referral-links/${encodeURIComponent(code)}`), [api, code]);
  const { state, reload } = useResource(load);

  useEffect(() => rememberReferral(code), [code]);
  const invalid = state.status === 'ready' && !state.data.link.valid;
  useEffect(() => {
    if (invalid) forgetReferral();
  }, [invalid]);

  // Signed in but not yet a customer or pro: the role question is next, and sends the code.
  if (auth.status === 'signedIn' && !auth.user.role) return <Navigate to="/signin" replace />;
  const member = auth.status === 'signedIn' ? auth.user : null;

  return (
    <div className="app-frame signin-frame">
      <main className="app-body">
        <div className="signin stack">
          <div className="signin-hero small-hero">
            <span className="logo-mark big">
              <Icon name="gift" />
            </span>
            <p className="brand">{t('app.name')}</p>
          </div>
          <ResourceState state={state} reload={reload}>
            {({ link }) =>
              member?.role ? (
                <>
                  <h1 className="signin-title">{t('referral.landing.memberTitle')}</h1>
                  <p className="center">{t('referral.landing.memberText')}</p>
                  <Link to={HOME_OF[member.role]} className="cta center">
                    {t('referral.landing.open')}
                  </Link>
                </>
              ) : link.valid ? (
                <>
                  <h1 className="signin-title">{t('referral.landing.title', { amount: euro(link.creditCents) })}</h1>
                  <p className="center">{t('referral.landing.text', { amount: euro(link.creditCents) })}</p>
                  <Link to="/signup" className="cta center">
                    {t('referral.landing.signUp')} <Icon name="arrowR" />
                  </Link>
                  <p className="small muted center">
                    <Link to="/signin?method=phone">{t('referral.landing.phone')}</Link>
                  </p>
                  <p className="tiny muted center">{t('referral.landing.note')}</p>
                </>
              ) : (
                <>
                  <h1 className="signin-title">{t('referral.landing.invalidTitle')}</h1>
                  <p className="center">{t('referral.landing.invalidText')}</p>
                  <Link to="/signin" className="cta center">
                    {t('referral.landing.open')}
                  </Link>
                </>
              )
            }
          </ResourceState>
        </div>
      </main>
    </div>
  );
}
