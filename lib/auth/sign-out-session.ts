import {
  blockRevenueCatIdentityAccess,
  detachRevenueCatIdentity,
  logOutRevenueCatIdentity,
} from '@/lib/subscriptions';
import { supabase } from '@/lib/supabase';
import { unregisterPushToken } from '@/lib/notifications/push';
import { logger } from '@/lib/telemetry/logger';
import {
  runAuthMonetizationTeardown,
  type SignOutScope,
} from '@/lib/auth/auth-monetization-lifecycle';

export async function signOutSupabaseSession(options?: {
  scope?: SignOutScope;
  reason?: string;
  clearRevenueCatSdkIdentity?: boolean;
  pushRegistrationCleanup?: Promise<void>;
}) {
  const pushRegistrationCleanup = options?.scope === 'others'
    ? Promise.resolve()
    : options?.pushRegistrationCleanup ?? unregisterPushToken();
  const reason = options?.reason ?? 'explicit_sign_out';
  detachRevenueCatIdentity(reason);
  const result = await runAuthMonetizationTeardown({
    blockRevenueCatAccess: blockRevenueCatIdentityAccess,
    revenueCatLogOut: options?.clearRevenueCatSdkIdentity
      ? () => logOutRevenueCatIdentity(reason)
      : undefined,
    supabaseSignOut: async () => {
      // The retiring installation still needs its own authenticated scope for remote cleanup.
      await pushRegistrationCleanup.catch(() => undefined);
      const response = options?.scope
        ? await supabase.auth.signOut({ scope: options.scope })
        : await supabase.auth.signOut();
      return { error: response.error ?? null };
    },
  });

  if (result.revenueCatError) {
    logger.warn('revenuecat.identity.logout', { succeeded: false, reason });
  }
  if (result.supabaseError) {
    logger.warn('[auth] supabase_sign_out_failed', { reason });
  }

  return result;
}
