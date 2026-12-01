import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useParams } from 'react-router';
import { useApi } from '../api/ApiContext';
import { useResource } from '../api/useResource';
import { ResourceState } from '../components/ResourceState';
import { AppHeader } from '../shells/Shells';
import { ChatView } from './ChatView';

interface PlanChat {
  planName: string;
  otherName: string | null;
  otherPhotoId: string | null;
}

/** The pro opens the chat from a visit's page, and goes back there; opened from a message, back to the week. */
function proBack(state: unknown): string {
  const back = (state as { back?: unknown } | null)?.back;
  return typeof back === 'string' && /^\/pro\/visits\/[0-9a-zA-Z-]+$/.test(back) ? back : '/pro/week';
}

/** The chat between the customer and the regular pro of a monthly plan (D125), on either side. */
export function PlanChatPage({ side }: { side: 'customer' | 'pro' }) {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { state: from } = useLocation();
  const api = useApi();
  const base = `${side === 'customer' ? '/subscriptions' : '/pro/plan-chats'}/${encodeURIComponent(id)}`;
  const back = side === 'customer' ? `/my-plans/${encodeURIComponent(id)}` : proBack(from);
  const load = useCallback(() => api.get<{ chat: PlanChat }>(`${base}/chat`), [api, base]);
  const { state, reload } = useResource(load);
  if (state.status !== 'ready') {
    return (
      <>
        <AppHeader title={t('subscription.chat')} back={back} />
        <ResourceState state={state} reload={reload}>
          {() => null}
        </ResourceState>
      </>
    );
  }
  const { chat } = state.data;
  const name = chat.otherName ?? t(side === 'customer' ? 'problem.yourPro' : 'chat.yourCustomer');
  return (
    <ChatView
      side={side}
      path={`${base}/messages`}
      otherName={name}
      otherPhotoId={chat.otherPhotoId}
      statusLine={t(side === 'customer' ? 'subscription.chatRegularPro' : 'subscription.chatCustomer')}
      subtitle={chat.planName}
      back={back}
      events={[]}
      quickReplies={side === 'customer' ? [t('chat.quick.thanks'), t('chat.quick.home'), t('chat.quick.gate')] : []}
      closedText={t('errors.plan_chat_closed')}
    />
  );
}
