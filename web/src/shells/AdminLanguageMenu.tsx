import { useTranslation } from 'react-i18next';
import { useApi } from '../api/ApiContext';
import type { User } from '../api/types';
import { useAuth, useUser } from '../auth/AuthContext';
import { ErrorText } from '../components/ErrorText';
import { Icon } from '../components/Icon';
import { MenuButton } from '../components/MenuButton';
import { isAppLanguage, LANGUAGE, LANGUAGES } from '../i18n';
import { useAction } from '../lib/useAction';

/**
 * The compact language choice in the control panel's header (D129): a globe, the code of the language shown and an
 * arrow, opening English (EN), Deutsch (DE) and Shqip (SQ). The choice is saved to this teammate's own account, so it
 * comes back at every sign-in and changes nothing for other teammates, customers or pros. Every text of the panel
 * follows at once (AuthContext applies the account's language).
 */
export function AdminLanguageMenu() {
  const { t } = useTranslation();
  const api = useApi();
  const user = useUser();
  const { setUser } = useAuth();
  const save = useAction();
  const current = isAppLanguage(user.language) ? user.language : LANGUAGE;

  async function choose(language: string) {
    if (language === current) return;
    const result = await save.run(() => api.patch<{ user: User; language: string }>('/account/language', { language }));
    if (result) setUser(result.user);
  }

  return (
    <div className="admin-language">
      <MenuButton
        className="abtn ghost lang-btn"
        menuLabel={t('admin.language.menu')}
        disabled={save.busy}
        ariaLabel={t('admin.language.button', { language: t(`language.names.${current}`) })}
        items={LANGUAGES.map((code) => ({
          key: code,
          label: `${t(`language.names.${code}`)} (${code.toUpperCase()})`,
          lang: code,
          checked: code === current,
          onSelect: () => void choose(code),
        }))}
      >
        <Icon name="globe" />
        <span>{current.toUpperCase()}</span>
        <Icon name="chevD" />
      </MenuButton>
      <ErrorText error={save.error} />
    </div>
  );
}
