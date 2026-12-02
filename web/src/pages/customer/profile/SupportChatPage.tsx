import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../../../api/ApiContext';
import type { SupportMessage, SupportThread } from '../../../api/types';
import { ErrorText } from '../../../components/ErrorText';
import { Icon } from '../../../components/Icon';
import { ResourceState } from '../../../components/ResourceState';
import { useAction } from '../../../lib/useAction';
import { AppHeader } from '../../../shells/Shells';
import { CUSTOMER_HELP_PATH, SupportCenterTabs } from '../../../support/IssuePages';
import { SupportMessages } from '../../../support/SupportMessages';
import { SUPPORT_MESSAGE_MAX, useThread } from '../../../support/useThread';

/**
 * "Chat with us" (D115): the customer's conversation with the MISK team, opened from Help & support or from a
 * notification about a reply. The first message starts it. Replies come from "MISK support", without a name. Since D126
 * the Conversations tab of the person's support, beside Reported issues, and in the pro app too (`base`).
 */
export function SupportChatPage({ base = CUSTOMER_HELP_PATH }: { base?: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const { state, reload, add, loadOlder, older } = useThread<SupportThread>({
    side: 'customer',
    path: '/support/messages',
    readPath: '/support/read',
  });
  const [text, setText] = useState('');
  const action = useAction();
  const sending = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const lastId = state.status === 'ready' ? state.data.messages.at(-1)?.id : undefined;

  // New messages scroll into view; earlier ones loaded above do not.
  useEffect(() => {
    if (lastId) end.current?.scrollIntoView?.({ block: 'end' });
  }, [lastId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = text.trim();
    if (!body || sending.current) return;
    sending.current = true;
    const result = await action.run(() => api.post<{ message: SupportMessage }>('/support/messages', { body }));
    sending.current = false;
    // Kept when sending failed, and when something else was typed meanwhile.
    if (!result) return;
    setText((current) => (current === text ? '' : current));
    add(result.message);
  }

  return (
    <div className="chat support-app">
      <AppHeader title={t('supportChat.title')} back={base} />
      <div className="support-center-bar">
        <SupportCenterTabs base={base} />
      </div>
      <ResourceState state={state} reload={reload}>
        {({ messages, hasMore }) => (
          <>
            <div className="chat-body" role="log" aria-live="polite" aria-label={t('chat.conversation', { name: t('supportChat.name') })}>
              <p className="tiny muted center">{t('supportChat.intro')}</p>
              {hasMore && (
                <button type="button" className="mini-btn support-earlier" disabled={older.busy} onClick={() => void loadOlder()}>
                  {t('supportChat.earlier')}
                </button>
              )}
              <ErrorText error={older.error} />
              {messages.length === 0 && <p className="small muted center">{t('supportChat.empty')}</p>}
              <SupportMessages
                messages={messages}
                side="customer"
                nameOf={(message) => (message.from === 'customer' ? t('chat.you') : t('supportChat.name'))}
              />
              <div ref={end} />
            </div>
            <div className="chat-foot">
              <form className="row gap8" onSubmit={(event) => void submit(event)}>
                <label htmlFor="support-input" className="visually-hidden">
                  {t('chat.message', { name: t('supportChat.name') })}
                </label>
                <input
                  id="support-input"
                  className="chat-input"
                  maxLength={SUPPORT_MESSAGE_MAX}
                  autoComplete="off"
                  placeholder={t('chat.placeholder', { name: t('supportChat.name') })}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
                <button type="submit" className="iconbtn send" aria-label={t('chat.send')} disabled={action.busy || !text.trim()}>
                  <Icon name="arrowR" />
                </button>
              </form>
              <ErrorText error={action.error} />
            </div>
          </>
        )}
      </ResourceState>
    </div>
  );
}
