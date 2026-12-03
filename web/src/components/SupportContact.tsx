import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Icon } from './Icon';

/** A support email with the subject filled in, so the team sees at once what it is about. */
export function supportMailto(email: string, subject: string): string {
  return `mailto:${email}?subject=${encodeURIComponent(subject)}`;
}

/**
 * "Chat with us" as one full-width button under the common questions (D92, D100, D130). With `chatTo` it opens the
 * chat in the app (D115); otherwise an email to SUPPORT_EMAIL, or, when that is not set up, it explains how to reach
 * the team. There is no "Call": MISK has no phone support (D130).
 */
export function SupportContact({
  support,
  mailSubject,
  chatClassName = 'cta',
  chatTo,
}: {
  support: { email: string | null } | null;
  mailSubject: string;
  /** The pro app shows "Chat with us" in its dark colour. */
  chatClassName?: string;
  /** The page of the chat with the team; without it "Chat with us" opens an email. */
  chatTo?: string;
}) {
  const { t } = useTranslation();
  const [missing, setMissing] = useState(false);
  const className = `${chatClassName} help-chat`;
  return (
    <>
      {chatTo ? (
        <Link className={className} to={chatTo}>
          <Icon name="chat" /> {t('help.chat')}
        </Link>
      ) : support?.email ? (
        <a className={className} href={supportMailto(support.email, mailSubject)}>
          <Icon name="chat" /> {t('help.chat')}
        </a>
      ) : (
        <button
          type="button"
          className={className}
          aria-expanded={missing}
          aria-controls={missing ? 'help-no-contact' : undefined}
          onClick={() => setMissing(!missing)}
        >
          <Icon name="chat" /> {t('help.chat')}
        </button>
      )}
      {missing && (
        <p id="help-no-contact" className="small muted help-note" role="status">
          {t('help.noContact')}
        </p>
      )}
      {chatTo ? (
        <p className="tiny muted help-note">{t('help.inAppNote')}</p>
      ) : (
        support?.email && <p className="tiny muted help-note">{t('help.chatNote')}</p>
      )}
    </>
  );
}
