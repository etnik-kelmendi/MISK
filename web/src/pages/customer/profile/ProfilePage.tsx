import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useApi } from '../../../api/ApiContext';
import type { FavouritePro } from '../../../api/types';
import { useResource } from '../../../api/useResource';
import { useAuth, useUser } from '../../../auth/AuthContext';
import { ThemeDeviceNote, ThemeToggle } from '../../../components/DarkModeSwitch';
import { Icon, type IconKey } from '../../../components/Icon';
import { Avatar } from '../../../components/Photos';
import { isAppLanguage, LANGUAGE } from '../../../i18n';
import { AppHeader } from '../../../shells/Shells';
import { useAddresses } from '../Addresses';
import { DeleteAccountSheet } from './DeleteAccountSheet';

/** Where Profile's sections live (D92). Receipts are the "Past & receipts" tab of Bookings (D67). */
export const PROFILE_PATHS = {
  personal: '/profile/personal',
  addresses: '/profile/addresses',
  payments: '/profile/payments',
  receipts: '/bookings?tab=past',
  notifications: '/profile/notifications',
  favourites: '/favourites',
  language: '/profile/language',
  becomePro: '/profile/become-a-pro',
  invite: '/profile/invite',
  giftCards: '/profile/gift-cards',
  invoiceDetails: '/profile/invoice-details',
  help: '/profile/help',
  legal: '/profile/terms',
} as const;

/** "Sara Meier", or just the first name. */
export function fullName(user: { firstName: string | null; lastName: string | null }): string {
  return [user.firstName, user.lastName].filter(Boolean).join(' ');
}

/** One row of a Profile list: icon, label, an optional value and the arrow. */
function ProfileRow({ to, icon, label, value, state }: { to: string; icon: IconKey; label: string; value?: ReactNode; state?: unknown }) {
  return (
    <li>
      <Link to={to} state={state} className="lrow">
        <span className="li" aria-hidden="true">
          <Icon name={icon} />
        </span>
        <span className="grow">{label}</span>
        <span className="lv">
          {value}
          <Icon name="chevR" />
        </span>
      </Link>
    </li>
  );
}

/**
 * The customer's Profile (D92, D118): photo, name and phone number, the Account list (Favourite pros first, then
 * Personal information and the rest), the MISK list with Language, Log out and Delete account (D97).
 * A pro booking for themselves (D64) has "Switch to Pro app" as the first Account row, directly above Favourite pros,
 * instead of "Become a pro" (D103, D127).
 */
export function ProfilePage() {
  const { t } = useTranslation();
  const api = useApi();
  const user = useUser();
  const { logout } = useAuth();
  const navigate = useNavigate();
  const addresses = useAddresses();
  const loadFavourites = useCallback(() => api.get<{ pros: FavouritePro[] }>('/favourites/pros'), [api]);
  const favourites = useResource(loadFavourites);
  const name = fullName(user) || t('profile.noName');
  const isPro = user.role === 'pro';
  const addressCount = addresses.state.status === 'ready' ? addresses.state.data.addresses.length : null;
  const favouriteCount = favourites.state.status === 'ready' ? favourites.state.data.pros.length : null;
  // Sub-pages go back to Profile; Favourites is also opened from Home.
  const fromProfile = { back: '/profile' };
  const [deleting, setDeleting] = useState(false);

  return (
    <>
      {/* Light or dark at the top right (D165). */}
      <AppHeader title={t('nav.profile')} right={<ThemeToggle />} />
      <div className="body">
        <ThemeDeviceNote />
        <section className="card row profile-head" aria-label={t('profile.you')}>
          <Avatar name={name} />
          <span className="grow">
            <span className="b block profile-name">{name}</span>
            <span className="small muted block">{user.phone ?? user.email ?? t('profile.noPhone')}</span>
          </span>
        </section>

        <h2 className="h-sm">{t('profile.account')}</h2>
        <ul className="lgroup plist" aria-label={t('profile.account')}>
          {/* The pro app with the same account (D103, D127); the pro Profile has the button back. */}
          {isPro && <ProfileRow to="/pro" icon="repeat" label={t('nav.switchToPro')} />}
          <ProfileRow
            to={PROFILE_PATHS.favourites}
            state={fromProfile}
            icon="heart"
            label={t('profile.favourites')}
            value={favouriteCount ? <span>{favouriteCount}</span> : null}
          />
          <ProfileRow to={PROFILE_PATHS.personal} icon="user" label={t('profile.personal')} />
          <ProfileRow
            to={PROFILE_PATHS.addresses}
            icon="pin"
            label={t('profile.addresses')}
            value={addressCount ? <span>{addressCount}</span> : null}
          />
          <ProfileRow to={PROFILE_PATHS.payments} icon="card" label={t('profile.payments')} />
          <ProfileRow to={PROFILE_PATHS.receipts} icon="file" label={t('profile.receipts')} />
          {/* What VAT invoices show for this customer, such as a company name (D146). */}
          <ProfileRow to={PROFILE_PATHS.invoiceDetails} icon="file" label={t('invoice.detailsTitle')} />
          {!isPro && <ProfileRow to={PROFILE_PATHS.notifications} icon="bell" label={t('profile.notifications')} />}
        </ul>

        <h2 className="h-sm">{t('profile.misk')}</h2>
        <ul className="lgroup plist" aria-label={t('profile.misk')}>
          {/* Give €10, get €10 (D140): customers invite friends; a pro's code would give a friend nothing. */}
          {!isPro && <ProfileRow to={PROFILE_PATHS.invite} icon="gift" label={t('profile.invite')} />}
          {/* Customers buy gift cards for a service (D142). */}
          {!isPro && <ProfileRow to={PROFILE_PATHS.giftCards} icon="tag" label={t('profile.giftCards')} />}
          {!isPro && (
            <ProfileRow
              to={PROFILE_PATHS.becomePro}
              icon="wrench"
              label={t('profile.becomePro')}
              value={<span className="badge g">{t('profile.sameAccount')}</span>}
            />
          )}
          {/* Directly above Help & support (D118); each language is named in itself. */}
          <ProfileRow
            to={PROFILE_PATHS.language}
            icon="chat"
            label={t('proProfile.language')}
            value={<span>{t(`language.names.${isAppLanguage(user.language) ? user.language : LANGUAGE}`)}</span>}
          />
          <ProfileRow to={PROFILE_PATHS.help} icon="help" label={t('profile.help')} />
          <ProfileRow to={PROFILE_PATHS.legal} icon="shield" label={t('profile.legal')} />
        </ul>

        <div className="lgroup profile-exit">
          <button type="button" className="lrow" onClick={() => void logout().then(() => navigate('/signin'))}>
            <span className="li" aria-hidden="true">
              <Icon name="logout" />
            </span>
            <span className="grow">{t('profile.logOut')}</span>
          </button>
          <button type="button" className="lrow danger-row" aria-haspopup="dialog" onClick={() => setDeleting(true)}>
            <span className="li" aria-hidden="true">
              <Icon name="trash" />
            </span>
            <span className="grow">{t('deleteAccount.row')}</span>
          </button>
        </div>
      </div>
      {deleting && (
        <DeleteAccountSheet
          onClose={() => setDeleting(false)}
          // The account and its sessions are gone: the goodbye screen signs the app out (D97).
          onDeleted={() => void navigate('/account-deleted', { replace: true, state: { signOut: true } })}
        />
      )}
    </>
  );
}
