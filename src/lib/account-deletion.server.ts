/**
 * Stage B: Safe, Idempotent, Recoverable Account Deletion Orchestration.
 *
 * Disabled by default until candidate migration 0035 is approved/applied AND
 * `ACCOUNT_DELETION_ENABLED === "true"` + `account_retention_config.deletion_enabled === true`.
 */

import { z } from "zod";

export const ACCOUNT_DELETION_CONFIRMATION_PHRASE = "DELETE MY ACCOUNT";

export const AccountDeletionRequestInput = z.object({
  confirmationText: z.string().min(1).max(64),
  challengeId: z.string().uuid(),
  challengeNonce: z.string().min(16).max(128),
});

export const AccountDeletionIssueChallengeInput = z.object({
  authMethod: z.enum(["password", "email_otp", "google_oauth"]),
});

export const AccountDeletionConfirmChallengeInput = z.object({
  challengeId: z.string().uuid(),
  challengeNonce: z.string().min(16).max(128),
  authMethod: z.enum(["password", "email_otp", "google_oauth"]),
  password: z.string().min(1).max(256).optional(),
  emailOtpToken: z.string().min(4).max(32).optional(),
});

export type AccountDeletionPreview = {
  deletion_enabled: boolean;
  manual_deletion_enabled?: boolean;
  subscription_active: boolean;
  subscription_plan: string | null;
  subscription_expires_at: string | null;
  subscription_credits: number;
  purchased_credits: number;
  wallet_credits: number;
  cash_ngn?: number;
  wallet_usd?: number;
  creator_earnings_ngn?: number;
  pending_creator_payouts_ngn?: number;
  pending_affiliate_commissions_ngn?: number;
  private_trades_to_delete: number;
  shared_trades_to_anonymize: number;
  pending_reminders_to_cancel: number;
  financial_records_preserved: number;
  moderation_reports_preserved: number;
  accounting_retention_days: number | null;
  abuse_evidence_retention_days: number | null;
};

export type AccountRetentionGateStatus = {
  selfServiceEnvEnabled: boolean;
  manualEnvEnabled: boolean;
  dbDeletionEnabled: boolean;
  dbManualDeletionEnabled: boolean;
  selfServiceEnabled: boolean;
  manualDeletionEnabled: boolean;
  accountingRetentionDays: number | null;
  abuseEvidenceRetentionDays: number | null;
};

export type AccountDeletionJsonValue =
  | string
  | number
  | boolean
  | null
  | AccountDeletionJsonValue[]
  | { [key: string]: AccountDeletionJsonValue };

export type AccountDeletionPrepareResult = {
  ok: boolean;
  idempotent?: boolean;
  recover?: boolean;
  status: string;
  storage_paths: string[];
  storage_cleaned?: boolean;
  auth_deleted?: boolean;
  deleted_account_ref: string;
  entitlement_snapshot?: Record<string, AccountDeletionJsonValue>;
};

export type AccountDeletionJobAdminSummary = {
  user_id: string;
  deleted_account_ref: string;
  status: string;
  requested_at: string;
  completed_at: string | null;
  storage_cleaned_at: string | null;
  auth_deleted_at: string | null;
  last_error: string | null;
  attempt_count: number;
  updated_at: string;
  entitlement_snapshot?: Record<string, AccountDeletionJsonValue>;
};

export type AccountDeletionRecoveryJob = {
  user_id: string;
  deleted_account_ref: string;
  status: string;
  storage_paths: string[];
  storage_cleaned: boolean;
  auth_deleted: boolean;
  entitlement_snapshot?: Record<string, AccountDeletionJsonValue>;
  last_error?: string | null;
  attempt_count?: number;
};

export type AccountDeletionReauthChallenge = {
  challenge_id: string;
  challenge_nonce: string;
  auth_method: "password" | "email_otp" | "google_oauth";
  expires_at: string;
};

export type AccountDeletionDeps = {
  isFeatureEnabled?: () => boolean;
  isManualDeletionEnabled?: () => boolean;
  getPreviewRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
  }) => Promise<{ data: AccountDeletionPreview | null; error: { message: string } | null }>;
  issueReauthChallengeRpc?: (args: {
    _actor_id: string;
    _session_id: string | null;
    _auth_method: "password" | "email_otp" | "google_oauth";
  }) => Promise<{ data: AccountDeletionReauthChallenge | null; error: { message: string } | null }>;
  verifyPasswordCredential?: (
    userId: string,
    password: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  verifyEmailOtpCredential?: (
    userId: string,
    otpToken: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  confirmReauthChallengeRpc?: (args: {
    _actor_id: string;
    _challenge_id: string;
    _challenge_nonce: string;
    _current_session_id: string | null;
    _server_verified_credential: boolean;
  }) => Promise<{ data: { ok: boolean } | null; error: { message: string } | null }>;
  prepareAndScrubRpc: (args: {
    _actor_id: string;
    _session_id: string | null;
    _confirmation_text: string;
    _challenge_id: string;
    _challenge_nonce: string;
    _reauth_max_age_seconds: number;
  }) => Promise<{ data: AccountDeletionPrepareResult | null; error: { message: string } | null }>;
  adminManualPrepareRpc?: (args: {
    _actor_admin_id: string;
    _target_user_id: string;
    _reason: string;
  }) => Promise<{ data: AccountDeletionPrepareResult | null; error: { message: string } | null }>;
  markStageRpc: (args: {
    _user_id: string;
    _status: string;
    _storage_cleaned: boolean;
    _auth_deleted: boolean;
    _error_text: string | null;
  }) => Promise<{ error: { message: string } | null }>;
  removeStorageObjects: (paths: string[]) => Promise<{ ok: boolean; error?: string }>;
  banAuthUser?: (userId: string) => Promise<{ ok: boolean; error?: string }>;
  banAndDeleteAuthUser: (userId: string) => Promise<{ ok: boolean; error?: string }>;
  adminListJobsRpc?: (args: {
    _actor_user_id: string;
    _status: string | null;
  }) => Promise<{ data: AccountDeletionJobAdminSummary[] | null; error: { message: string } | null }>;
  adminGetJobRpc?: (args: {
    _actor_user_id: string;
    _target_user_id: string;
  }) => Promise<{ data: AccountDeletionRecoveryJob | null; error: { message: string } | null }>;
};

export function friendlyDeletionError(code: string): string {
  const lower = (code || "").toLowerCase();
  if (lower.includes("manual_deletion_disabled")) {
    return "Admin-assisted account deletion is not currently enabled.";
  }
  if (lower.includes("account_deletion_disabled")) {
    return "Automated self-service account deletion is not currently enabled.";
  }
  if (lower.includes("session_revoked") || lower.includes("not_authenticated")) {
    return "Your session is missing or expired. Please sign in again.";
  }
  if (lower.includes("recent_auth_required")) {
    return "Please sign out and sign back in recently before deleting your account.";
  }
  if (lower.includes("confirmation_required")) {
    return `Type "${ACCOUNT_DELETION_CONFIRMATION_PHRASE}" to confirm permanent deletion.`;
  }
  return "Could not complete account deletion cleanly. Your account remains locked and recoverable; retry or contact support.";
}

export async function getAccountDeletionPreviewWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  deps: AccountDeletionDeps,
): Promise<{ ok: true; preview: AccountDeletionPreview } | { ok: false; reason: string }> {
  const envEnabled = deps.isFeatureEnabled
    ? deps.isFeatureEnabled()
    : (typeof process !== "undefined" ? process.env?.ACCOUNT_DELETION_ENABLED : undefined) === "true";
  const envManualEnabled = deps.isManualDeletionEnabled
    ? deps.isManualDeletionEnabled()
    : (typeof process !== "undefined"
        ? process.env?.ACCOUNT_MANUAL_DELETION_ENABLED
        : undefined) === "true";

  const { data, error } = await deps.getPreviewRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
  });
  if (error || !data) {
    return { ok: false, reason: friendlyDeletionError(error?.message || "session_revoked") };
  }
  return {
    ok: true,
    preview: {
      ...data,
      deletion_enabled: Boolean(envEnabled && data.deletion_enabled),
      manual_deletion_enabled: Boolean(envManualEnabled && data.manual_deletion_enabled),
      cash_ngn: Number(data.cash_ngn ?? 0),
      wallet_usd: Number(data.wallet_usd ?? 0),
      creator_earnings_ngn: Number(data.creator_earnings_ngn ?? 0),
      pending_creator_payouts_ngn: Number(data.pending_creator_payouts_ngn ?? 0),
      pending_affiliate_commissions_ngn: Number(data.pending_affiliate_commissions_ngn ?? 0),
    },
  };
}

export async function issueAccountDeletionReauthChallengeWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: AccountDeletionDeps,
): Promise<{ ok: true; challenge: AccountDeletionReauthChallenge } | { ok: false; reason: string }> {
  const envEnabled = deps.isFeatureEnabled
    ? deps.isFeatureEnabled()
    : (typeof process !== "undefined" ? process.env?.ACCOUNT_DELETION_ENABLED : undefined) === "true";
  if (!envEnabled) {
    return { ok: false, reason: friendlyDeletionError("account_deletion_disabled") };
  }
  if (!deps.issueReauthChallengeRpc) {
    return { ok: false, reason: "Reauthentication dependency unavailable." };
  }
  const input = AccountDeletionIssueChallengeInput.parse(rawInput);
  const { data, error } = await deps.issueReauthChallengeRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _auth_method: input.authMethod,
  });
  if (error || !data) {
    return { ok: false, reason: friendlyDeletionError(error?.message || "session_revoked") };
  }
  return { ok: true, challenge: data };
}

export async function confirmAccountDeletionReauthChallengeWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: AccountDeletionDeps,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const envEnabled = deps.isFeatureEnabled
    ? deps.isFeatureEnabled()
    : (typeof process !== "undefined" ? process.env?.ACCOUNT_DELETION_ENABLED : undefined) === "true";
  if (!envEnabled) {
    return { ok: false, reason: friendlyDeletionError("account_deletion_disabled") };
  }
  if (!deps.confirmReauthChallengeRpc) {
    return { ok: false, reason: "Reauthentication confirmation dependency unavailable." };
  }
  const input = AccountDeletionConfirmChallengeInput.parse(rawInput);

  let serverVerifiedCredential = false;
  if (input.authMethod === "password") {
    if (!input.password || !deps.verifyPasswordCredential) {
      return { ok: false, reason: friendlyDeletionError("recent_auth_required") };
    }
    const ver = await deps.verifyPasswordCredential(actorUserId, input.password);
    if (!ver.ok) {
      return { ok: false, reason: "Incorrect password confirmation." };
    }
    serverVerifiedCredential = true;
  } else if (input.authMethod === "email_otp") {
    if (!input.emailOtpToken || !deps.verifyEmailOtpCredential) {
      return { ok: false, reason: friendlyDeletionError("recent_auth_required") };
    }
    const ver = await deps.verifyEmailOtpCredential(actorUserId, input.emailOtpToken);
    if (!ver.ok) {
      return { ok: false, reason: "Invalid or expired email verification code." };
    }
    serverVerifiedCredential = true;
  }

  const { error } = await deps.confirmReauthChallengeRpc({
    _actor_id: actorUserId,
    _challenge_id: input.challengeId,
    _challenge_nonce: input.challengeNonce,
    _current_session_id: authSessionId,
    _server_verified_credential: serverVerifiedCredential,
  });
  if (error) {
    return { ok: false, reason: friendlyDeletionError(error.message) };
  }
  return { ok: true };
}

async function completePreparedDeletionCleanup(
  targetUserId: string,
  state: {
    storagePaths: string[];
    storageCleaned: boolean;
    authDeleted: boolean;
    deletedAccountRef: string;
  },
  deps: AccountDeletionDeps,
): Promise<
  | { ok: true; deletedAccountRef: string; storageCleaned: true; authDeleted: true }
  | { ok: false; reason: string }
> {
  let storageCleaned = state.storageCleaned;
  if (!storageCleaned) {
    const cleanPaths = state.storagePaths.filter(
      (p) => typeof p === "string" && p.trim().length > 0,
    );
    const stRes =
      cleanPaths.length > 0 ? await deps.removeStorageObjects(cleanPaths) : { ok: true };
    if (!stRes.ok) {
      if (deps.banAuthUser) {
        await deps.banAuthUser(targetUserId).catch(() => {});
      }
      await deps
        .markStageRpc({
          _user_id: targetUserId,
          _status: "failed_recoverable",
          _storage_cleaned: false,
          _auth_deleted: false,
          _error_text: stRes.error || "storage_cleanup_failed",
        })
        .catch(() => {});
      return { ok: false, reason: stRes.error || "storage_cleanup_failed" };
    }
    storageCleaned = true;
    await deps
      .markStageRpc({
        _user_id: targetUserId,
        _status: "auth_cleanup",
        _storage_cleaned: true,
        _auth_deleted: false,
        _error_text: null,
      })
      .catch(() => {});
  }

  if (!state.authDeleted) {
    const authRes = await deps.banAndDeleteAuthUser(targetUserId);
    if (!authRes.ok) {
      await deps
        .markStageRpc({
          _user_id: targetUserId,
          _status: "failed_recoverable",
          _storage_cleaned: storageCleaned,
          _auth_deleted: false,
          _error_text: authRes.error || "auth_delete_failed",
        })
        .catch(() => {});
      return { ok: false, reason: authRes.error || "auth_delete_failed" };
    }
  }

  await deps
    .markStageRpc({
      _user_id: targetUserId,
      _status: "completed",
      _storage_cleaned: true,
      _auth_deleted: true,
      _error_text: null,
    })
    .catch(() => {});

  return {
    ok: true,
    deletedAccountRef: state.deletedAccountRef,
    storageCleaned: true,
    authDeleted: true,
  };
}

export async function executeAccountDeletionWithDeps(
  actorUserId: string,
  authSessionId: string | null,
  rawInput: unknown,
  deps: AccountDeletionDeps,
): Promise<
  | {
      ok: true;
      status: "completed";
      idempotent: boolean;
      deletedAccountRef: string;
      entitlementSnapshot?: Record<string, AccountDeletionJsonValue>;
    }
  | { ok: false; recoverable: boolean; reason: string }
> {
  const envEnabled = deps.isFeatureEnabled
    ? deps.isFeatureEnabled()
    : (typeof process !== "undefined" ? process.env?.ACCOUNT_DELETION_ENABLED : undefined) === "true";
  if (!envEnabled) {
    return {
      ok: false,
      recoverable: false,
      reason: friendlyDeletionError("account_deletion_disabled"),
    };
  }

  const input = AccountDeletionRequestInput.parse(rawInput);
  const { data: prep, error: prepErr } = await deps.prepareAndScrubRpc({
    _actor_id: actorUserId,
    _session_id: authSessionId,
    _confirmation_text: input.confirmationText,
    _challenge_id: input.challengeId,
    _challenge_nonce: input.challengeNonce,
    _reauth_max_age_seconds: 900,
  });

  if (prepErr || !prep) {
    return {
      ok: false,
      recoverable: false,
      reason: friendlyDeletionError(prepErr?.message || "account_deletion_failed"),
    };
  }

  if (prep.status === "completed") {
    return {
      ok: true,
      status: "completed",
      idempotent: true,
      deletedAccountRef: prep.deleted_account_ref,
      entitlementSnapshot: prep.entitlement_snapshot,
    };
  }

  const cleanup = await completePreparedDeletionCleanup(
    actorUserId,
    {
      storagePaths: prep.storage_paths ?? [],
      storageCleaned: Boolean(prep.storage_cleaned),
      authDeleted: Boolean(prep.auth_deleted),
      deletedAccountRef: prep.deleted_account_ref,
    },
    deps,
  );
  if (!cleanup.ok) {
    return {
      ok: false,
      recoverable: true,
      reason: friendlyDeletionError(cleanup.reason),
    };
  }

  return {
    ok: true,
    status: "completed",
    idempotent: Boolean(prep.idempotent),
    deletedAccountRef: prep.deleted_account_ref,
    entitlementSnapshot: prep.entitlement_snapshot,
  };
}

/**
 * Server/admin manual fulfillment path for verified support@njikotrade.com deletion requests
 * while self-service automated deletion remains disabled.
 */
export async function fulfillManualAccountDeletionWithDeps(
  actorAdminUserId: string,
  targetUserId: string,
  reason: string,
  deps: AccountDeletionDeps,
): Promise<
  | {
      ok: true;
      status: "completed";
      idempotent: boolean;
      deletedAccountRef: string;
      entitlementSnapshot?: Record<string, AccountDeletionJsonValue>;
    }
  | { ok: false; recoverable: boolean; reason: string }
> {
  const envManualEnabled = deps.isManualDeletionEnabled
    ? deps.isManualDeletionEnabled()
    : (typeof process !== "undefined" ? process.env?.ACCOUNT_MANUAL_DELETION_ENABLED : undefined) ===
      "true";
  if (!envManualEnabled) {
    return {
      ok: false,
      recoverable: false,
      reason: "Admin-assisted account deletion is not currently enabled.",
    };
  }
  if (!deps.adminManualPrepareRpc) {
    return { ok: false, recoverable: false, reason: "Manual deletion dependency unavailable." };
  }
  const cleanReason = (reason || "").trim();
  if (cleanReason.length < 5) {
    return { ok: false, recoverable: false, reason: "Verified support ticket/request reason is required." };
  }

  const { data: prep, error: prepErr } = await deps.adminManualPrepareRpc({
    _actor_admin_id: actorAdminUserId,
    _target_user_id: targetUserId,
    _reason: cleanReason,
  });
  if (prepErr || !prep) {
    return {
      ok: false,
      recoverable: false,
      reason: friendlyDeletionError(prepErr?.message || "Could not prepare manual account deletion."),
    };
  }

  if (prep.status === "completed") {
    return {
      ok: true,
      status: "completed",
      idempotent: true,
      deletedAccountRef: prep.deleted_account_ref,
      entitlementSnapshot: prep.entitlement_snapshot,
    };
  }

  const cleanup = await completePreparedDeletionCleanup(
    targetUserId,
    {
      storagePaths: prep.storage_paths ?? [],
      storageCleaned: Boolean(prep.storage_cleaned),
      authDeleted: Boolean(prep.auth_deleted),
      deletedAccountRef: prep.deleted_account_ref,
    },
    deps,
  );
  if (!cleanup.ok) {
    return {
      ok: false,
      recoverable: true,
      reason: cleanup.reason,
    };
  }

  return {
    ok: true,
    status: "completed",
    idempotent: Boolean(prep.idempotent),
    deletedAccountRef: prep.deleted_account_ref,
    entitlementSnapshot: prep.entitlement_snapshot,
  };
}

/**
 * Server/admin recovery path for `failed_recoverable` or stalled deletion jobs.
 * Does NOT require a customer session (which was already revoked during scrub).
 */
export async function recoverAccountDeletionWithDeps(
  actorAdminUserId: string,
  targetUserId: string,
  deps: AccountDeletionDeps,
): Promise<
  | {
      ok: true;
      status: "completed";
      deletedAccountRef: string;
      storageCleaned: boolean;
      authDeleted: boolean;
    }
  | { ok: false; reason: string }
> {
  if (!deps.adminGetJobRpc) {
    return { ok: false, reason: "Recovery lookup dependency unavailable." };
  }
  const { data: job, error: jobErr } = await deps.adminGetJobRpc({
    _actor_user_id: actorAdminUserId,
    _target_user_id: targetUserId,
  });
  if (jobErr) {
    return { ok: false, reason: jobErr.message || "Could not load deletion job." };
  }
  if (!job) {
    return { ok: false, reason: "Account deletion job not found." };
  }
  if (job.status === "completed") {
    return {
      ok: true,
      status: "completed",
      deletedAccountRef: job.deleted_account_ref,
      storageCleaned: true,
      authDeleted: true,
    };
  }

  const cleanup = await completePreparedDeletionCleanup(
    targetUserId,
    {
      storagePaths: job.storage_paths ?? [],
      storageCleaned: Boolean(job.storage_cleaned),
      authDeleted: Boolean(job.auth_deleted),
      deletedAccountRef: job.deleted_account_ref,
    },
    deps,
  );
  if (!cleanup.ok) {
    return { ok: false, reason: cleanup.reason };
  }

  return {
    ok: true,
    status: "completed",
    deletedAccountRef: job.deleted_account_ref,
    storageCleaned: true,
    authDeleted: true,
  };
}

export async function createSupabaseAccountDeletionDeps(): Promise<AccountDeletionDeps> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = supabaseAdmin as any;

  return {
    isFeatureEnabled: () =>
      (typeof process !== "undefined" ? process.env?.ACCOUNT_DELETION_ENABLED : undefined) ===
      "true",
    isManualDeletionEnabled: () =>
      (typeof process !== "undefined"
        ? process.env?.ACCOUNT_MANUAL_DELETION_ENABLED
        : undefined) === "true",
    getPreviewRpc: async (args) => {
      const rpcRes = await admin.rpc("account_get_deletion_preview", args);
      if (rpcRes.error || !rpcRes.data) return rpcRes;
      if (typeof rpcRes.data.cash_ngn === "number") return rpcRes;
      const [profRes, payoutRes, affProfRes, cfgRes] = await Promise.all([
        admin
          .from("profiles")
          .select("cash_ngn, wallet_usd, creator_earnings_ngn")
          .eq("id", args._actor_id)
          .maybeSingle(),
        admin
          .from("creator_payouts")
          .select("amount_ngn")
          .eq("user_id", args._actor_id)
          .eq("status", "pending"),
        admin
          .from("affiliate_profiles")
          .select("id")
          .eq("user_id", args._actor_id)
          .maybeSingle(),
        admin
          .from("account_retention_config")
          .select("manual_deletion_enabled")
          .eq("id", true)
          .maybeSingle(),
      ]);
      let pendingAffNgn = 0;
      if (affProfRes?.data?.id) {
        const commRes = await admin
          .from("affiliate_commissions")
          .select("commission_amount_ngn")
          .eq("affiliate_id", affProfRes.data.id)
          .in("status", ["pending_review", "approved"]);
        pendingAffNgn = (commRes.data ?? []).reduce(
          (sum: number, r: { commission_amount_ngn?: number }) =>
            sum + Number(r.commission_amount_ngn ?? 0),
          0,
        );
      }
      const pendingPayoutNgn = (payoutRes.data ?? []).reduce(
        (sum: number, r: { amount_ngn?: number }) => sum + Number(r.amount_ngn ?? 0),
        0,
      );
      return {
        data: {
          ...rpcRes.data,
          manual_deletion_enabled: Boolean(cfgRes.data?.manual_deletion_enabled),
          cash_ngn: Number(profRes.data?.cash_ngn ?? 0),
          wallet_usd: Number(profRes.data?.wallet_usd ?? 0),
          creator_earnings_ngn: Number(profRes.data?.creator_earnings_ngn ?? 0),
          pending_creator_payouts_ngn: pendingPayoutNgn,
          pending_affiliate_commissions_ngn: pendingAffNgn,
        },
        error: null,
      };
    },
    issueReauthChallengeRpc: (args) => admin.rpc("account_deletion_issue_reauth_challenge", args),
    confirmReauthChallengeRpc: (args) => admin.rpc("account_deletion_confirm_reauth_challenge", args),
    prepareAndScrubRpc: (args) => admin.rpc("account_delete_prepare_and_scrub", args),
    adminManualPrepareRpc: (args) => admin.rpc("admin_manual_prepare_and_scrub", args),
    markStageRpc: (args) => admin.rpc("account_delete_mark_stage", args),
    adminListJobsRpc: (args) => admin.rpc("admin_list_account_deletion_jobs", args),
    adminGetJobRpc: (args) => admin.rpc("admin_get_account_deletion_job", args),
    async verifyPasswordCredential(userId, password) {
      try {
        const { data: uRes, error: uErr } = await admin.auth.admin.getUserById(userId);
        const email = uRes?.user?.email;
        if (uErr || !email) return { ok: false, error: "user_email_unavailable" };
        const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
        const SUPABASE_ANON =
          process.env.SUPABASE_PUBLISHABLE_KEY ||
          process.env.SUPABASE_ANON_KEY ||
          process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
          process.env.VITE_SUPABASE_ANON_KEY;
        if (!SUPABASE_URL || !SUPABASE_ANON) {
          return { ok: false, error: "auth_env_missing" };
        }
        const resp = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: SUPABASE_ANON,
          },
          body: JSON.stringify({ email, password }),
        });
        return resp.ok ? { ok: true } : { ok: false, error: "invalid_password" };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "password_verify_failed" };
      }
    },
    async verifyEmailOtpCredential(userId, otpToken) {
      try {
        const { data: uRes, error: uErr } = await admin.auth.admin.getUserById(userId);
        const email = uRes?.user?.email;
        if (uErr || !email) return { ok: false, error: "user_email_unavailable" };
        const { data: verData, error: verErr } = await admin.auth.verifyOtp({
          email,
          token: otpToken.trim(),
          type: "email",
        });
        return !verErr && verData?.user?.id === userId
          ? { ok: true }
          : { ok: false, error: verErr?.message || "invalid_otp" };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "otp_verify_failed" };
      }
    },
    async banAuthUser(userId) {
      try {
        const { error } = await admin.auth.admin.updateUserById(userId, {
          ban_duration: "876000h",
        });
        return error ? { ok: false, error: error.message } : { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "auth_ban_error" };
      }
    },
    async removeStorageObjects(paths) {
      try {
        const clean = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
        for (let i = 0; i < clean.length; i += 100) {
          const chunk = clean.slice(i, i + 100);
          const { error } = await admin.storage.from("chart-uploads").remove(chunk);
          if (error) return { ok: false, error: error.message };
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "storage_remove_error" };
      }
    },
    async banAndDeleteAuthUser(userId) {
      try {
        // Lock account permanently first so even if hard delete retries transiently, sign-in stays impossible.
        await admin.auth.admin
          .updateUserById(userId, { ban_duration: "876000h" })
          .catch(() => {});
        const { error } = await admin.auth.admin.deleteUser(userId);
        if (error && !String(error.message || "").toLowerCase().includes("not found")) {
          return { ok: false, error: error.message };
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "auth_delete_error" };
      }
    },
  };
}
