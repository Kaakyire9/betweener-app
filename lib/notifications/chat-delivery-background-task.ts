import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';

import {
  acknowledgeBackgroundChatDelivery,
  extractBackgroundChatDeliveryIdentity,
} from '../chat/background-delivery-receipt.ts';
import { createSessionBoundDataClient, supabase } from '../supabase.ts';

export const CHAT_DELIVERY_BACKGROUND_TASK = 'betweener-chat-delivery-v1';

const getSessionBinding = async () => {
  const { data, error } = await supabase.auth.getSession();
  const session = data.session;
  if (error || !session?.user?.id || !session.access_token) return null;
  return { userId: session.user.id, accessToken: session.access_token };
};

if (!TaskManager.isTaskDefined(CHAT_DELIVERY_BACKGROUND_TASK)) {
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(
    CHAT_DELIVERY_BACKGROUND_TASK,
    async ({ data, error }) => {
      if (error) return Notifications.BackgroundNotificationTaskResult.Failed;
      const identity = extractBackgroundChatDeliveryIdentity(data);
      if (!identity) return Notifications.BackgroundNotificationTaskResult.NoData;
      const result = await acknowledgeBackgroundChatDelivery(identity, {
        getSession: getSessionBinding,
        createClient: (accessToken) => createSessionBoundDataClient(() => accessToken),
      });
      if (result === 'retry') return Notifications.BackgroundNotificationTaskResult.Failed;
      return result === 'acknowledged'
        ? Notifications.BackgroundNotificationTaskResult.NewData
        : Notifications.BackgroundNotificationTaskResult.NoData;
    },
  );
}

// Registration is persistent and idempotent. Keep this at module scope so a
// headless notification runtime can resolve the task before React mounts.
void Notifications.registerTaskAsync(CHAT_DELIVERY_BACKGROUND_TASK).catch(() => undefined);

