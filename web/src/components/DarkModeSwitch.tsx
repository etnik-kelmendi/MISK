import { useTranslation } from 'react-i18next';
import { setThemeChoice, useTheme } from '../lib/theme';
import { Icon } from './Icon';

/**
 * "Dark mode" as a row of a Profile list (D136): the switch shows the mode in use, so it starts on when the phone is
 * dark. Turning it on or off is remembered on this device; while it follows the phone the row says so, otherwise it
 * offers "Use device setting" to follow the phone again.
 */
export function DarkModeRow() {
  const { t } = useTranslation();
  const { choice, theme } = useTheme();
  const dark = theme === 'dark';
  return (
    <li className="lrow">
      <span className="li" aria-hidden="true">
        <Icon name="moon" />
      </span>
      <span className="grow">
        <span id="dark-mode-label" className="block">
          {t('theme.dark')}
        </span>
        {choice === 'system' ? (
          <span id="dark-mode-text" className="tiny muted block">
            {t('theme.followsDevice')}
          </span>
        ) : (
          <button type="button" className="linkbtn tiny theme-reset" onClick={() => setThemeChoice('system')}>
            {t('theme.useDevice')}
          </button>
        )}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={dark}
        aria-labelledby="dark-mode-label"
        aria-describedby={choice === 'system' ? 'dark-mode-text' : undefined}
        className={`toggle ${dark ? 'on' : ''}`}
        onClick={() => setThemeChoice(dark ? 'light' : 'dark')}
      />
    </li>
  );
}

/** The control panel's header button (D136): a moon, or a sun in dark mode, that turns dark mode on and off. */
export function DarkModeButton() {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className="abtn ghost theme-btn"
      aria-pressed={dark}
      title={t('theme.dark')}
      onClick={() => setThemeChoice(dark ? 'light' : 'dark')}
    >
      <Icon name={dark ? 'sun' : 'moon'} />
      <span className="visually-hidden">{t('theme.dark')}</span>
    </button>
  );
}
