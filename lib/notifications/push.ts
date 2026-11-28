import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';
import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';
import { createSessionBoundDataClient } from '@/lib/supabase';
import { captureMessage } from '@/lib/telemetry/sentry';
import { createInstallationIdLookup } from './installation-id';
import { notifyPushRegistration } from './push-registration-events';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: false,
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: true,
  }),
});

const LOG_THROTTLE_MS = 60_000;
const PUSH_TOKEN_RETRY_DELAYS_MS = [0, 900, 2_400] as const;
const PUSH_REVOCATION_TIMEOUT_MS = 3_000;
const logLastAtByKey = new Map<string, number>();
const INSTALLATION_ID_PREFIX = 'betweener.push.installation-id';

const PUSH_ENVIRONMENTS = {
  staging: {
    applicationId: 'com.aduboffour.betweener.staging',
    projectId: '7f38a835-2da7-419b-a20b-e1a12e021547',
    apiOrigin: 'https://xsgzxadwuxuziubglvps.supabase.co',
  },
  production: {
    applicationId: 'com.aduboffour.betweener',
    projectId: '7de6cdc4-8616-446f-99de-82764af3a7e6',
    apiOrigin: 'https://jbyblhithbqwojhwlenv.supabase.co',
  },
} as const;

let registrationAttempt = 0;
let signedOutGeneration: string | null = null;
let mutationTail = Promise.resolve();

const serializePushMutation = (run: () => Promise<void>) => {
  const operation = mutationTail.then(run);
  mutationTail = operation.catch(() => undefined);
  return operation;
};

const wait = (delayMs: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, delayMs));

const isTransientPushTokenError = (error: unknown) => {
  const message = String((error as any)?.message || error || '').toLowerCase();
  return (
    message.includes('fetchrequestcanceledexception') ||
    message.includes('request has been canceled') ||
    message.includes('request has been cancelled') ||
    message.includes('fetch failed') ||
    message.includes('network request failed')
  );
};

const getExpoPushTokenWithRetry = async (
  projectId: string,
  devicePushToken: Notifications.DevicePushToken | undefined,
  isCurrent: () => boolean,
) => {
  let lastError: unknown = null;

  for (const delayMs of PUSH_TOKEN_RETRY_DELAYS_MS) {
    if (delayMs > 0) await wait(delayMs);
    if (!isCurrent()) return null;
    try {
      return await Notifications.getExpoPushTokenAsync(
        devicePushToken ? { projectId, devicePushToken } : { projectId },
      );
    } catch (error) {
      lastError = error;
      if (!isTransientPushTokenError(error)) throw error;
    }
  }

  throw lastError;
};

const logOnce = (key: string, context: Record<string, unknown>) => {
  const now = Date.now();
  const last = logLastAtByKey.get(key) || 0;
  if (now - last < LOG_THROTTLE_MS) return;
  logLastAtByKey.set(key, now);
  try {
    captureMessage(`[push] ${key}`, context);
  } catch {
    // best-effort only
  }
};

const getPushAppIdentity = () => {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  const configured = Constants.expoConfig?.extra?.appIdentity;
  const variant = String(configured?.variant || '').trim().toLowerCase();
  const bundleIdentifier = String(configured?.bundleIdentifier || '').trim();
  const nativeApplicationId = String(Application.applicationId || '').trim();
  if (variant !== 'staging' && variant !== 'production') return null;
  const expected = PUSH_ENVIRONMENTS[variant];
  if (bundleIdentifier !== expected.applicationId || nativeApplicationId !== expected.applicationId) return null;
  const projectIds = [
    Constants.easConfig?.projectId,
    Constants.expoConfig?.extra?.eas?.projectId,
    Constants.expoConfig?.extra?.projectId,
    configured?.easProjectId,
  ].map(value => String(value ?? '').trim()).filter(Boolean);
  if (!projectIds.length || projectIds.some(value => value !== expected.projectId)) return null;
  const apiUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim().replace(/\/$/, '');
  if (apiUrl !== expected.apiOrigin) return null;
  const configuredRef = String(configured?.supabaseProjectRef ?? '').trim();
  if (configuredRef && expected.apiOrigin !== `https://${configuredRef}.supabase.co`) return null;
  return { variant, bundleIdentifier, projectId: expected.projectId };
};

const pushInstallationKey = (applicationId: string) => `${INSTALLATION_ID_PREFIX}.${applicationId}`;

const readPushInstallationId = async (applicationId: string) => {
  const existing = String(await SecureStore.getItemAsync(pushInstallationKey(applicationId)) || '').trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)
    ? existing : null;
};

const loadPushInstallationId = async (applicationId: string) => {
  const existing = await readPushInstallationId(applicationId);
  if (existing) return existing;
  const installationId = Crypto.randomUUID();
  await SecureStore.setItemAsync(pushInstallationKey(applicationId), installationId, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  return installationId;
};
export const getPushInstallationId = createInstallationIdLookup(loadPushInstallationId);

const ensureAndroidChannel = async () => {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('default', {
    name: 'Default',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#FF231F7C',
    enableVibrate: true,
    enableLights: true,
  });

  // Dedicated channel for chat-style notifications (messages, reactions).
  // If the server sends `channelId: "messages"` but the channel doesn't exist,
  // Android may drop the notification on API 26+.
  await Notifications.setNotificationChannelAsync('messages', {
    name: 'Messages',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 180, 120, 180],
    lightColor: '#0EA5A4',
    enableVibrate: true,
    enableLights: true,
  });
};

const ensureCategories = async () => {
  // Categories are used for interactive notifications (actions).
  // We set them up early so "categoryId" from push payloads is recognized.
  try {
    await Notifications.setNotificationCategoryAsync('bt_message', [
      {
        identifier: 'OPEN_CHAT',
        buttonTitle: 'Open',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_message_reaction', [
      {
        identifier: 'OPEN_CHAT',
        buttonTitle: 'Open',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_match', [
      {
        identifier: 'OPEN_PROFILE',
        buttonTitle: 'View',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_system_message', [
      {
        identifier: 'OPEN_PROFILE',
        buttonTitle: 'Open',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_intent_request', [
      {
        identifier: 'OPEN_PROFILE',
        buttonTitle: 'Open',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_verification_outcome', [
      {
        identifier: 'OPEN_PROFILE',
        buttonTitle: 'Review',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_relationship_compass_ready', [
      {
        identifier: 'OPEN_COMPASS',
        buttonTitle: 'Open',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_moment_post', [
      {
        identifier: 'OPEN_MOMENTS',
        buttonTitle: 'View',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_moment_comment', [
      {
        identifier: 'OPEN_MOMENTS',
        buttonTitle: 'Open',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }

  try {
    await Notifications.setNotificationCategoryAsync('bt_moment_reaction', [
      {
        identifier: 'OPEN_MOMENTS',
        buttonTitle: 'Open',
        options: { opensAppToForeground: true },
      },
    ]);
  } catch {
    // best-effort only
  }
};

export const initPushNotificationUX = async () => {
  // Safe to call multiple times (idempotent on both platforms).
  await ensureAndroidChannel();
  await ensureCategories();
};

type PushAppIdentity = NonNullable<ReturnType<typeof getPushAppIdentity>>;
type PushPermission = Notifications.NotificationPermissionsStatus & {
  status?: string;
  granted?: boolean;
  canAskAgain?: boolean;
};
let permissionPromptInFlight: Promise<PushPermission> | null = null;
let permissionPromptRevision = 0;
let lastPermissionPromptResult: PushPermission | null = null;
const isPushGranted = (permission: PushPermission) => permission.granted ?? permission.status === 'granted';

const revokePushInstallation = async (
  appIdentity: PushAppIdentity,
  userId: string,
  accessToken: () => string,
) => {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const operation = readPushInstallationId(appIdentity.bundleIdentifier).then(async installationId => {
    if (!installationId) return;
    await serializePushMutation(async () => {
      if (controller.signal.aborted) return;
      const client = createSessionBoundDataClient(() => {
        if (controller.signal.aborted) throw new Error('push_revocation_cancelled');
        return accessToken();
      });
      const { error } = await client.from('push_tokens').delete()
        .eq('user_id', userId)
        .eq('app_environment', appIdentity.variant)
        .eq('application_id', appIdentity.bundleIdentifier)
        .eq('expo_project_id', appIdentity.projectId)
        .eq('installation_id', installationId)
        .abortSignal(controller.signal);
      if (error) logOnce('installation_revocation_unconfirmed', {});
    });
  });
  try {
    await Promise.race([
      operation,
      new Promise<void>(resolve => {
        timeout = setTimeout(() => {
          controller.abort();
          logOnce('installation_revocation_unconfirmed', {});
          resolve();
        }, PUSH_REVOCATION_TIMEOUT_MS);
      }),
    ]);
  } catch {
    logOnce('installation_revocation_unconfirmed', {});
  } finally {
    clearTimeout(timeout);
  }
};

/** Retire pending registration synchronously and revoke only this installation using the retiring session. */
export const unregisterPushToken = (userId?: string) => {
  const owner = getApplicationChatSession().owner;
  const session = owner.snapshot();
  if (!session || (userId && session.userId !== userId) || signedOutGeneration === session.generation) {
    return Promise.resolve();
  }
  signedOutGeneration = session.generation;
  registrationAttempt += 1;
  const appIdentity = getPushAppIdentity();
  if (!Device.isDevice || !appIdentity) return Promise.resolve();
  try {
    const token = owner.accessToken(session);
    return revokePushInstallation(appIdentity, session.userId, () => token);
  } catch {
    logOnce('installation_revocation_unconfirmed', {});
    return Promise.resolve();
  }
};

const register = async (
  userId: string,
  requestPermission: boolean | (() => boolean),
  isActive: () => boolean,
  devicePushToken?: Notifications.DevicePushToken,
) => {
  if (!userId || !Device.isDevice) return;
  const appIdentity = getPushAppIdentity();
  if (!appIdentity) {
    logOnce('missing_application_provenance', {});
    return;
  }
  const owner = getApplicationChatSession().owner;
  const session = owner.snapshot();
  if (!session || session.userId !== userId || signedOutGeneration === session.generation) return;
  const attempt = ++registrationAttempt;
  const isCurrent = () =>
    attempt === registrationAttempt && isActive() && owner.snapshot()?.generation === session.generation;
  const accessToken = () => {
    if (!isCurrent()) throw new Error('push_registration_retired');
    return owner.accessToken(session);
  };

  const { projectId } = appIdentity;
  try {
    await initPushNotificationUX();
    if (!isCurrent()) return;
    const promptRevisionAtRead = permissionPromptRevision;
    let permission: PushPermission = await Notifications.getPermissionsAsync();
    if (!isCurrent()) return;
    const promptCompletedSinceRead = promptRevisionAtRead !== permissionPromptRevision
      && lastPermissionPromptResult !== null;
    if (promptCompletedSinceRead && lastPermissionPromptResult) {
      permission = lastPermissionPromptResult;
    }
    const pendingPrompt = permissionPromptInFlight;
    if (pendingPrompt) {
      permission = await pendingPrompt;
      if (!isCurrent()) return;
    }
    const mayRequestPermission = typeof requestPermission === 'function'
      ? requestPermission()
      : requestPermission;
    if (!pendingPrompt && !promptCompletedSinceRead && !isPushGranted(permission)
      && mayRequestPermission && permission.canAskAgain !== false) {
      const prompt = Notifications.requestPermissionsAsync();
      permissionPromptInFlight = prompt;
      try {
        permission = await prompt;
        lastPermissionPromptResult = permission;
        permissionPromptRevision += 1;
      } finally {
        if (permissionPromptInFlight === prompt) permissionPromptInFlight = null;
      }
    }
    if (!isCurrent()) return;
    if (!isPushGranted(permission)) {
      await revokePushInstallation(appIdentity, userId, accessToken);
      return;
    }

    const issuedToken = await getExpoPushTokenWithRetry(projectId, devicePushToken, isCurrent);
    const token = issuedToken?.data ?? '';
    if (!isCurrent() || !/^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/.test(token) || token.length > 512) return;
    const installationId = await getPushInstallationId(appIdentity.bundleIdentifier);
    await serializePushMutation(async () => {
      if (!isCurrent()) return;
      const client = createSessionBoundDataClient(accessToken);
      const { error } = await client.rpc('upsert_push_token_v2', {
        p_user_id: userId,
        p_token: token,
        p_platform: Platform.OS,
        p_device_id: installationId,
        p_app_version: Constants.nativeAppVersion || null,
        p_app_environment: appIdentity.variant,
        p_application_id: appIdentity.bundleIdentifier,
        p_expo_project_id: projectId,
        p_installation_id: installationId,
      });
      if (!isCurrent()) return;
      if (error) {
        logOnce('upsert_error', { platform: Platform.OS });
        return;
      }
      logOnce('registered', { platform: Platform.OS });
      notifyPushRegistration(userId, installationId);
    });
  } catch {
    if (isCurrent()) logOnce('registration_unavailable', { platform: Platform.OS });
  }
};

export const registerPushToken = (userId: string) => register(userId, true, () => true);

export const startPushRegistration = (userId: string) => {
  if (!Device.isDevice || !getPushAppIdentity()) return;
  let active = true;
  let initialPermissionCheckPending = true;
  const owner = getApplicationChatSession().owner;
  const takeInitialPermissionCheck = () => {
    if (!initialPermissionCheckPending) return false;
    initialPermissionCheckPending = false;
    return true;
  };
  const refresh = (token?: Notifications.DevicePushToken) =>
    void register(userId, takeInitialPermissionCheck, () => active, token);
  const unsubscribe = owner.subscribe(() => refresh());
  const appState = AppState.addEventListener('change', state => {
    if (state === 'active') refresh();
  });
  // The callback supplies the rotated native token. Re-fetching that native token here can recurse.
  const tokens = Notifications.addPushTokenListener(token => refresh(token));
  refresh();
  return () => {
    active = false;
    unsubscribe();
    appState.remove();
    tokens.remove();
  };
};
