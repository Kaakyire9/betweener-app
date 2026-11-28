// @ts-nocheck
// Supabase Edge Function - runs in Deno runtime
// @deno-types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts"

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { getSupabaseAdminKey } from "../_shared/supabase-admin-key.ts";
import { getSupabasePublicApiKey } from "../_shared/supabase-public-key.ts";
import { ChatWorkerRecoveryHold, chatRecoveryHoldResponse, createLegacyChatWorkerFence, readChatRecoveryRouteDecision } from "../_shared/chat-recovery-route-gate.ts";

const ALLOWED_REASON_KEYS = new Set([
  "not_enough_matches",
  "not_feeling_safe",
  "taking_a_break",
  "met_someone",
  "too_many_notifications",
  "too_expensive",
  "technical_issues",
  "privacy_concerns",
  "not_for_me",
  "other",
]);

type DeleteAccountPayload = {
  reasonKeys?: string[];
  feedback?: string | null;
};

// Local candidate hold: bucket names alone do not prove account ownership,
// retention obligations or coverage of every object path. Removing this hold
// also does not prove the cross-service restore/deletion boundary is safe.
const ACCOUNT_ERASURE_OWNERSHIP_QUALIFIED = false;

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const chunk = <T,>(items: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const STORAGE_BUCKETS_TO_CLEAN = [
  "profile-photos",
  "profile-videos",
  "moments",
  "chat-media",
  "voice-messages",
  "verification-docs",
  "circle-images",
  "moderated-profile-media",
  "profile-media-staging-v1-2",
  "chat-attachment-staging-v1-2",
  "view-once-moderation",
] as const;

// Existing messages and their attachments remain available to the other
// participant after an account deletion. A sender/profile prefix is not an
// ownership or reference proof, so this legacy prefix scan must never remove
// from buckets that may contain published or in-flight Chat media. Retaining
// a whole bucket here is conservative; it does not prove peer access or a
// complete erasure protocol, and the main account-erasure hold remains closed.
const CHAT_STORAGE_EXCLUDED_FROM_ACCOUNT_PREFIX_CLEANUP = new Set<string>([
  "chat-media",
  "voice-messages",
  "chat-attachment-staging-v1-2",
  "view-once-moderation",
]);

const normalizeStoragePrefix = (prefix: string) => {
  const cleaned = String(prefix || "").trim().replace(/^\/+|\/+$/g, "");
  return cleaned ? `${cleaned}/` : "";
};

const joinStoragePath = (prefix: string, name: string) =>
  `${normalizeStoragePrefix(prefix)}${String(name || "").trim()}`;

const collectStoragePaths = async (
  service: ReturnType<typeof createClient>,
  bucket: string,
  prefix: string,
  assertSameGeneration: () => Promise<void>,
): Promise<string[]> => {
  const normalizedPrefix = normalizeStoragePrefix(prefix);
  if (!normalizedPrefix) return [];

  const paths: string[] = [];
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    await assertSameGeneration();
    const { data, error } = await service.storage.from(bucket).list(normalizedPrefix, {
      limit: pageSize,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (error || !Array.isArray(data)) {
      throw new Error(`Unable to list account storage in ${bucket}.`);
    }
    for (const item of data) {
      const name = String((item as any)?.name || "").trim();
      if (!name) throw new Error(`Unable to identify account storage in ${bucket}.`);
      const hasFileMetadata = Boolean((item as any)?.id || (item as any)?.metadata);
      if (hasFileMetadata) {
        paths.push(joinStoragePath(normalizedPrefix, name));
        continue;
      }
      const nested = await collectStoragePaths(service, bucket, joinStoragePath(normalizedPrefix, name), assertSameGeneration);
      paths.push(...nested);
    }
    if (data.length < pageSize) break;
  }

  return paths;
};

const assertStorageInventory = async (
  service: ReturnType<typeof createClient>,
  assertSameGeneration: () => Promise<void>,
) => {
  // These names describe only the prefix cleanup implemented below. An exact
  // match does not prove account ownership, complete paths, retention rules,
  // cross-service recovery safety, or even the visibility of hidden buckets.
  const expected = new Set<string>(STORAGE_BUCKETS_TO_CLEAN);
  const listed = new Set<string>();
  const pageSize = 100;
  for (let offset = 0; offset <= 10000; offset += pageSize) {
    await assertSameGeneration();
    const { data, error } = await service.storage.listBuckets({
      limit: pageSize, offset, sortColumn: "id", sortOrder: "asc",
    });
    if (error || !Array.isArray(data) || data.length > pageSize) {
      throw new Error("Unable to verify the account storage inventory.");
    }
    for (const item of data) {
      const id = typeof item?.id === "string" ? item.id : "";
      if (!id || !expected.has(id) || listed.has(id)) {
        throw new Error("Unable to verify the account storage inventory.");
      }
      listed.add(id);
    }
    if (data.length < pageSize) break;
    if (offset === 10000) throw new Error("Unable to verify the account storage inventory.");
  }
  if (listed.size !== expected.size) {
    throw new Error("Unable to verify the account storage inventory.");
  }

  // A missing-bucket response may also mean the service cannot access it.
  for (const bucket of STORAGE_BUCKETS_TO_CLEAN) {
    await assertSameGeneration();
    const { data: bucketInfo, error: bucketError } = await service.storage.getBucket(bucket);
    if (bucketError || !bucketInfo || bucketInfo.id !== bucket || bucketInfo.versioning_status !== "DISABLED") {
      // Plain-path remove does not erase archived versions. Do not claim an
      // account is erased if versioning is enabled, suspended or unknown.
      throw new Error(`Unable to verify account storage in ${bucket}.`);
    }
  }
};

const cleanupOwnedStorage = async (
  service: ReturnType<typeof createClient>,
  prefixes: string[],
  assertSameGeneration: () => Promise<void>,
) => {
  const uniquePrefixes = Array.from(new Set(prefixes.map(normalizeStoragePrefix).filter(Boolean)));
  if (uniquePrefixes.length === 0) return;

  // Recheck after profile masking and immediately before Storage cleanup.
  // This does not fence a concurrent bucket configuration change.
  await assertStorageInventory(service, assertSameGeneration);

  for (const bucket of STORAGE_BUCKETS_TO_CLEAN) {
    if (CHAT_STORAGE_EXCLUDED_FROM_ACCOUNT_PREFIX_CLEANUP.has(bucket)) continue;
    const bucketPaths = new Set<string>();

    for (const prefix of uniquePrefixes) {
      const paths = await collectStoragePaths(service, bucket, prefix, assertSameGeneration);
      for (const path of paths) bucketPaths.add(path);
    }

    for (const batch of chunk(Array.from(bucketPaths), 100)) {
      await assertSameGeneration();
      const { data, error } = await service.storage.from(bucket).remove(batch);
      // A successful HTTP response alone does not prove every requested file
      // was deleted. Stop before Auth deletion if the receipt is incomplete.
      const removed = Array.isArray(data) ? data.map((entry) => String(entry?.name || "")) : [];
      if (error || removed.length !== batch.length || new Set(removed).size !== batch.length
        || batch.some((path) => !removed.includes(path))) {
        throw new Error(`Unable to remove account storage in ${bucket}.`);
      }
    }
  }
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  let requestId: string | null = null;
  let service: ReturnType<typeof createClient> | null = null;
  let assertSameGeneration: (() => Promise<void>) | null = null;
  // Once dispatched, an Auth deletion can commit even if its response or a
  // later database write fails. Preserve the existing request for reconciliation
  // rather than recording a definite failure from an uncertain outcome.
  let authDeletionAttempted = false;

  try {
    const payload = (await req.json()) as DeleteAccountPayload;
    const reasonKeys = Array.isArray(payload.reasonKeys)
      ? Array.from(new Set(payload.reasonKeys.map((item) => String(item || "").trim()).filter(Boolean)))
      : [];
    const feedback = String(payload.feedback || "").trim();

    if (reasonKeys.length === 0) {
      return json(400, { error: "Select at least one reason before deleting your account." });
    }
    if (reasonKeys.some((key) => !ALLOWED_REASON_KEYS.has(key))) {
      return json(400, { error: "One or more account deletion reasons are invalid." });
    }
    if (feedback.length > 1000) {
      return json(400, { error: "Feedback must be 1000 characters or fewer." });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const anonKey = getSupabasePublicApiKey();
    const serviceRoleKey = getSupabaseAdminKey();
    const authHeader = req.headers.get("Authorization") || "";

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return json(500, { error: "Server configuration is incomplete." });
    }

    const authClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return json(401, { error: "Unauthorized" });
    }

    if (!ACCOUNT_ERASURE_OWNERSHIP_QUALIFIED) {
      return json(503, { error: "Account deletion is temporarily unavailable. Please try again later." });
    }

    service = createClient(supabaseUrl, serviceRoleKey);
    // This mixed erasure path can delete restored Chat objects. The recovery
    // procedure must resume it only with a verified ordinary target.
    assertSameGeneration = createLegacyChatWorkerFence(service);
    await assertSameGeneration();
    // Do not hide a profile or create a cleanup request when we already know
    // that the Storage inventory is inaccessible or its versioning is unsafe.
    await assertStorageInventory(service, assertSameGeneration);

    const { data: profileRow, error: profileError } = await service
      .from("profiles")
      .select("id")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle();

    if (profileError) {
      throw new Error(`Unable to load profile before deletion: ${profileError.message}`);
    }

    // A creator's Circle must be transferred to another member, not deleted.
    // Selection and atomic transfer are not implemented yet, so fail before
    // any account mutation when an owned Circle exists. This read cannot fence
    // a concurrent Circle creation; the main erasure gate stays closed.
    const circleOwnerChecks: [string, string][] = [["created_by_user_id", user.id]];
    if (profileRow?.id) circleOwnerChecks.push(["created_by_profile_id", profileRow.id]);
    for (const [ownerColumn, ownerId] of circleOwnerChecks) {
      await assertSameGeneration();
      const { data: ownedCircle, error: ownedCircleError } = await service
        .from("circles")
        .select("id")
        .eq(ownerColumn, ownerId)
        .limit(1)
        .maybeSingle();
      if (ownedCircleError) throw new Error("Unable to verify Circle ownership before deletion.");
      if (ownedCircle) {
        return json(503, { error: "Account deletion is temporarily unavailable. Please try again later." });
      }
    }

    await assertSameGeneration();
    const { data: insertedRequest, error: insertRequestError } = await service
      .from("account_deletion_requests")
      .insert({
        user_id: user.id,
        profile_id: profileRow?.id ?? null,
        contact_email: user.email ?? null,
        reason_keys: reasonKeys,
        feedback: feedback || null,
        metadata: {
          linked_providers: Array.isArray((user.app_metadata as any)?.providers)
            ? (user.app_metadata as any).providers
            : [],
          requested_via: "mobile_app",
        },
        status: "requested",
      })
      .select("id")
      .single();

    if (insertRequestError || !insertedRequest?.id) {
      throw new Error(insertRequestError?.message || "Unable to create deletion request.");
    }

    requestId = insertedRequest.id;

    // Prepare the chat-preference cleanup job before the Auth API call. This
    // job does not retry or reconcile the separate Auth and Storage operations.
    await assertSameGeneration();
    const cleanupGeneration = await readChatRecoveryRouteDecision(service);
    if (cleanupGeneration.state !== 'normal' || !cleanupGeneration.generationId || !cleanupGeneration.targetId) {
      throw new ChatWorkerRecoveryHold('hold');
    }
    const { error: cleanupPreparationError } = await service.rpc("rpc_prepare_chat_preference_cleanup", {
      p_request_id: requestId,
      p_generation_id: cleanupGeneration.generationId,
      p_target_id: cleanupGeneration.targetId,
    });
    if (cleanupPreparationError) {
      throw new Error(`Unable to prepare account cleanup: ${cleanupPreparationError.message}`);
    }

    await assertSameGeneration();
    const { data: deletionProfileId, error: profileMaskError } = await service.rpc(
      "rpc_mask_account_deletion_profile",
      { p_request_id: requestId },
    );
    if (profileMaskError) {
      throw new Error(`Unable to hide profile during deletion: ${profileMaskError.message}`);
    }

    await cleanupOwnedStorage(service, [user.id, deletionProfileId ?? ""], assertSameGeneration);

    await assertSameGeneration();
    const { error: momentsUpdateError } = await service
      .from("moments")
      .update({ is_deleted: true })
      .eq("user_id", user.id)
      .eq("is_deleted", false);

    if (momentsUpdateError) {
      throw new Error(`Unable to hide moments during deletion: ${momentsUpdateError.message}`);
    }

    if (deletionProfileId) {
      await assertSameGeneration();
      const { error: deleteSwipesError } = await service
        .from("swipes")
        .delete()
        .or(`swiper_id.eq.${deletionProfileId},target_id.eq.${deletionProfileId}`);

      if (deleteSwipesError) {
        throw new Error(`Unable to remove swipes during deletion: ${deleteSwipesError.message}`);
      }

      await assertSameGeneration();
      const { error: deleteMatchesError } = await service
        .from("matches")
        .delete()
        .or(`user1_id.eq.${deletionProfileId},user2_id.eq.${deletionProfileId}`);

      if (deleteMatchesError) {
        throw new Error(`Unable to remove matches during deletion: ${deleteMatchesError.message}`);
      }

      await assertSameGeneration();
      const { error: deleteIntentRequestsError } = await service
        .from("intent_requests")
        .delete()
        .or(`actor_id.eq.${deletionProfileId},recipient_id.eq.${deletionProfileId}`);

      if (deleteIntentRequestsError) {
        throw new Error(`Unable to remove intent requests during deletion: ${deleteIntentRequestsError.message}`);
      }

      await assertSameGeneration();
      const { error: deleteCircleMembershipsError } = await service
        .from("circle_members")
        .delete()
        .eq("profile_id", deletionProfileId);

      if (deleteCircleMembershipsError) {
        throw new Error(`Unable to remove circle memberships during deletion: ${deleteCircleMembershipsError.message}`);
      }
    }

    await assertSameGeneration();
    authDeletionAttempted = true;
    const { error: deleteUserError } = await service.auth.admin.deleteUser(user.id, true);
    if (deleteUserError) {
      throw new Error(`Unable to delete auth account: ${deleteUserError.message}`);
    }

    await assertSameGeneration();
    const { error: completeRequestError } = await service
      .from("account_deletion_requests")
      .update({
        status: "completed",
        completed_at: new Date().toISOString(),
        failure_reason: null,
      })
      .eq("id", requestId);

    if (completeRequestError) {
      throw new Error(`Unable to finalize deletion request: ${completeRequestError.message}`);
    }

    return json(200, { success: true });
  } catch (error) {
    if (error instanceof ChatWorkerRecoveryHold) return chatRecoveryHoldResponse('hold', corsHeaders);
    console.error("delete-account error", error);
    if (service && requestId && assertSameGeneration && !authDeletionAttempted) {
      try {
        await assertSameGeneration();
        await service
          .from("account_deletion_requests")
          .update({
            status: "failed",
            failure_reason: error instanceof Error ? error.message : "Unknown deletion failure",
          })
          .eq("id", requestId);
      } catch (updateError) {
        if (updateError instanceof ChatWorkerRecoveryHold) return chatRecoveryHoldResponse('hold', corsHeaders);
        console.error("delete-account request failure update error", updateError);
      }
    }
    return json(500, {
      error: authDeletionAttempted
        ? "Unable to confirm account deletion."
        : error instanceof Error ? error.message : "Unable to delete account right now.",
    });
  }
});
