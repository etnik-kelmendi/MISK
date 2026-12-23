import { useTranslation } from 'react-i18next';
import { setThemeChoice, useTheme } from '../lib/theme';
import { Icon } from './Icon';

/**
 * The app's light/dark button (D165): a round sun or moon at the top right of Profile, for customers and pros. One tap
 * switches between light and dark and is remembered on this device; it shows the mode a tap turns on, and is a toggle
 * named "Dark mode", pressed while dark mode is on.
 */
export function ThemeToggle() {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className="iconbtn theme-toggle"
      aria-pressed={dark}
      aria-label={t('theme.dark')}
      title={t(dark ? 'theme.toLight' : 'theme.toDark')}
      onClick={() => setThemeChoice(dark ? 'light' : 'dark')}
    >
      <Icon name={dark ? 'sun' : 'moon'} />
    </button>
  );
}

/**
 * Under the Profile header (D165): once light or dark was chosen on this device, a short line says so and offers to
 * follow the device again. Nothing while the app follows the device.
 */
export function ThemeDeviceNote() {
  const { t } = useTranslation();
  const { choice } = useTheme();
  if (choice === 'system') return null;
  return (
    <p className="tiny muted theme-device-note">
      {t(choice === 'dark' ? 'theme.chosenDark' : 'theme.chosenLight')}{' '}
      <button type="button" className="linkbtn tiny" onClick={() => setThemeChoice('system')}>
        {t('theme.useDevice')}
      </button>
    </p>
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
