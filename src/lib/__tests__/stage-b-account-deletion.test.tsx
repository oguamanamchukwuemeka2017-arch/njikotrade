import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ACCOUNT_DELETION_CONFIRMATION_PHRASE,
  confirmAccountDeletionReauthChallengeWithDeps,
  executeAccountDeletionWithDeps,
  fulfillManualAccountDeletionWithDeps,
  getAccountDeletionPreviewWithDeps,
  issueAccountDeletionReauthChallengeWithDeps,
  recoverAccountDeletionWithDeps,
  type AccountDeletionDeps,
} from "@/lib/account-deletion.server";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHALLENGE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CHALLENGE_NONCE = "nonce_1234567890abcdef1234567890abcdef";

function makeDeps(overrides?: Partial<AccountDeletionDeps>): AccountDeletionDeps {
  return {
    isFeatureEnabled: () => true,
    getPreviewRpc: vi.fn().mockResolvedValue({
      data: {
        deletion_enabled: true,
        subscription_active: true,
        subscription_plan: "pro_monthly",
        subscription_expires_at: "2026-12-31T00:00:00Z",
        subscription_credits: 18,
        purchased_credits: 40,
        wallet_credits: 40,
        private_trades_to_delete: 5,
        shared_trades_to_anonymize: 2,
        pending_reminders_to_cancel: 3,
        financial_records_preserved: 2,
        moderation_reports_preserved: 1,
        accounting_retention_days: null,
        abuse_evidence_retention_days: null,
      },
      error: null,
    }),
    prepareAndScrubRpc: vi.fn().mockResolvedValue({
      data: {
        ok: true,
        idempotent: false,
        status: "storage_cleanup",
        storage_paths: ["charts/private-1.png", "charts/proof-2.png"],
        storage_cleaned: false,
        auth_deleted: false,
        deleted_account_ref: "del_abc123",
        entitlement_snapshot: {
          subscription_active: true,
          purchased_credits: 40,
          accounting_retention_days: null,
        },
      },
      error: null,
    }),
    issueReauthChallengeRpc: vi.fn().mockResolvedValue({
      data: {
        challenge_id: CHALLENGE_ID,
        challenge_nonce: CHALLENGE_NONCE,
        auth_method: "google_oauth",
        expires_at: "2026-12-17T08:05:00Z",
      },
      error: null,
    }),
    verifyPasswordCredential: vi.fn().mockResolvedValue({ ok: true }),
    verifyEmailOtpCredential: vi.fn().mockResolvedValue({ ok: true }),
    confirmReauthChallengeRpc: vi.fn().mockResolvedValue({ data: { ok: true }, error: null }),
    markStageRpc: vi.fn().mockResolvedValue({ error: null }),
    removeStorageObjects: vi.fn().mockResolvedValue({ ok: true }),
    banAuthUser: vi.fn().mockResolvedValue({ ok: true }),
    banAndDeleteAuthUser: vi.fn().mockResolvedValue({ ok: true }),
    adminManualPrepareRpc: vi.fn().mockResolvedValue({
      data: {
        ok: true,
        idempotent: false,
        status: "storage_cleanup",
        storage_paths: ["charts/manual-1.png"],
        storage_cleaned: false,
        auth_deleted: false,
        deleted_account_ref: "del_manual123",
        entitlement_snapshot: { fulfillment_mode: "manual_support" },
      },
      error: null,
    }),
    adminGetJobRpc: vi.fn().mockResolvedValue({
      data: {
        user_id: USER_ID,
        deleted_account_ref: "del_abc123",
        status: "failed_recoverable",
        storage_paths: ["charts/private-1.png", "charts/proof-2.png"],
        storage_cleaned: false,
        auth_deleted: false,
      },
      error: null,
    }),
    ...overrides,
  };
}

describe("Stage B: Account Deletion Workflow & Recoverability", () => {
  it("keeps deletion gated by default and exposes transparent subscription/credit preview without finalizing unapproved retention days", async () => {
    const disabledDeps = makeDeps({ isFeatureEnabled: () => false });
    const prevRes = await getAccountDeletionPreviewWithDeps(USER_ID, "sess-1", disabledDeps);
    expect(prevRes.ok).toBe(true);
    if (prevRes.ok) {
      expect(prevRes.preview.deletion_enabled).toBe(false);
      expect(prevRes.preview.subscription_active).toBe(true);
      expect(prevRes.preview.purchased_credits).toBe(40);
      expect(prevRes.preview.accounting_retention_days).toBeNull();
      expect(prevRes.preview.abuse_evidence_retention_days).toBeNull();
    }

    const denied = await executeAccountDeletionWithDeps(
      USER_ID,
      "sess-1",
      {
        confirmationText: ACCOUNT_DELETION_CONFIRMATION_PHRASE,
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
      },
      disabledDeps,
    );
    expect(denied).toEqual({
      ok: false,
      recoverable: false,
      reason: "Automated self-service account deletion is not currently enabled.",
    });
  });

  it("executes storage cleanup, auth deletion, and final stage marking cleanly", async () => {
    const deps = makeDeps();
    const res = await executeAccountDeletionWithDeps(
      USER_ID,
      "sess-1",
      {
        confirmationText: ACCOUNT_DELETION_CONFIRMATION_PHRASE,
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
      },
      deps,
    );

    expect(res).toEqual({
      ok: true,
      status: "completed",
      idempotent: false,
      deletedAccountRef: "del_abc123",
      entitlementSnapshot: {
        subscription_active: true,
        purchased_credits: 40,
        accounting_retention_days: null,
      },
    });
    expect(deps.removeStorageObjects).toHaveBeenCalledWith([
      "charts/private-1.png",
      "charts/proof-2.png",
    ]);
    expect(deps.banAndDeleteAuthUser).toHaveBeenCalledWith(USER_ID);
    expect(deps.markStageRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        _user_id: USER_ID,
        _status: "completed",
        _storage_cleaned: true,
        _auth_deleted: true,
      }),
    );
  });

  it("enters failed_recoverable cleanly on transient storage/auth failure and resumes idempotently without leaving account active", async () => {
    const storageFailDeps = makeDeps({
      removeStorageObjects: vi.fn().mockResolvedValue({ ok: false, error: "s3_timeout" }),
    });
    const failedRes = await executeAccountDeletionWithDeps(
      USER_ID,
      "sess-1",
      {
        confirmationText: ACCOUNT_DELETION_CONFIRMATION_PHRASE,
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
      },
      storageFailDeps,
    );
    expect(failedRes.ok).toBe(false);
    if (!failedRes.ok) expect(failedRes.recoverable).toBe(true);
    expect(storageFailDeps.banAndDeleteAuthUser).not.toHaveBeenCalled();
    expect(storageFailDeps.markStageRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        _status: "failed_recoverable",
        _error_text: "s3_timeout",
      }),
    );

    // Retry when already completed returns idempotent success without re-deleting storage or auth
    const completedDeps = makeDeps({
      prepareAndScrubRpc: vi.fn().mockResolvedValue({
        data: {
          ok: true,
          idempotent: true,
          status: "completed",
          storage_paths: [],
          deleted_account_ref: "del_abc123",
        },
        error: null,
      }),
    });
    const idemp = await executeAccountDeletionWithDeps(
      USER_ID,
      "sess-1",
      {
        confirmationText: ACCOUNT_DELETION_CONFIRMATION_PHRASE,
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
      },
      completedDeps,
    );
    expect(idemp).toEqual({
      ok: true,
      status: "completed",
      idempotent: true,
      deletedAccountRef: "del_abc123",
      entitlementSnapshot: undefined,
    });
    expect(completedDeps.removeStorageObjects).not.toHaveBeenCalled();
    expect(completedDeps.banAndDeleteAuthUser).not.toHaveBeenCalled();
  });

  it("rejects stale auth or invalid confirmation cleanly", async () => {
    const deps = makeDeps({
      prepareAndScrubRpc: vi.fn().mockResolvedValue({
        data: null,
        error: { message: "recent_auth_required" },
      }),
    });
    const res = await executeAccountDeletionWithDeps(
      USER_ID,
      "sess-old",
      {
        confirmationText: ACCOUNT_DELETION_CONFIRMATION_PHRASE,
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
      },
      deps,
    );
    expect(res).toEqual({
      ok: false,
      recoverable: false,
      reason: "Please sign out and sign back in recently before deleting your account.",
    });
  });

  it("locks auth user immediately on storage failure and allows admin recovery after customer sessions are revoked", async () => {
    const deps = makeDeps({
      removeStorageObjects: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: "storage_timeout" })
        .mockResolvedValueOnce({ ok: true }),
    });

    const firstAttempt = await executeAccountDeletionWithDeps(
      USER_ID,
      "sess-1",
      {
        confirmationText: ACCOUNT_DELETION_CONFIRMATION_PHRASE,
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
      },
      deps,
    );
    expect(firstAttempt).toEqual({
      ok: false,
      recoverable: true,
      reason:
        "Could not complete account deletion cleanly. Your account remains locked and recoverable; retry or contact support.",
    });
    expect(deps.banAuthUser).toHaveBeenCalledWith(USER_ID);
    expect(deps.banAndDeleteAuthUser).not.toHaveBeenCalled();

    const recovery = await recoverAccountDeletionWithDeps(ADMIN_ID, USER_ID, deps);
    expect(recovery).toEqual({
      ok: true,
      status: "completed",
      deletedAccountRef: "del_abc123",
      storageCleaned: true,
      authDeleted: true,
    });
    expect(deps.removeStorageObjects).toHaveBeenCalledTimes(2);
    expect(deps.banAndDeleteAuthUser).toHaveBeenCalledWith(USER_ID);
    expect(deps.markStageRpc).toHaveBeenLastCalledWith(
      expect.objectContaining({
        _user_id: USER_ID,
        _status: "completed",
        _storage_cleaned: true,
        _auth_deleted: true,
      }),
    );
  });

  it("requires explicit post-challenge confirmation for password and Google OAuth reauthentication", async () => {
    const deps = makeDeps();
    const ch = await issueAccountDeletionReauthChallengeWithDeps(
      USER_ID,
      "sess-1",
      { authMethod: "google_oauth" },
      deps,
    );
    expect(ch.ok).toBe(true);

    const badPass = await confirmAccountDeletionReauthChallengeWithDeps(
      USER_ID,
      "sess-1",
      {
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
        authMethod: "password",
        password: "wrong",
      },
      makeDeps({ verifyPasswordCredential: vi.fn().mockResolvedValue({ ok: false }) }),
    );
    expect(badPass).toEqual({ ok: false, reason: "Incorrect password confirmation." });

    const okGoogle = await confirmAccountDeletionReauthChallengeWithDeps(
      USER_ID,
      "sess-2-fresh-oauth",
      {
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
        authMethod: "google_oauth",
      },
      deps,
    );
    expect(okGoogle).toEqual({ ok: true });
    expect(deps.confirmReauthChallengeRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        _current_session_id: "sess-2-fresh-oauth",
        _server_verified_credential: false,
      }),
    );
  });

  it("keeps admin manual deletion fail-closed by default and allows fulfillment only when explicitly enabled", async () => {
    const disabledManualDeps = makeDeps({ isFeatureEnabled: () => false });
    const denied = await fulfillManualAccountDeletionWithDeps(
      ADMIN_ID,
      USER_ID,
      "Verified request from support@njikotrade.com ticket #104",
      disabledManualDeps,
    );
    expect(denied).toEqual({
      ok: false,
      recoverable: false,
      reason: "Admin-assisted account deletion is not currently enabled.",
    });
    expect(disabledManualDeps.adminManualPrepareRpc).not.toHaveBeenCalled();

    const enabledManualDeps = makeDeps({
      isFeatureEnabled: () => false,
      isManualDeletionEnabled: () => true,
    });
    const res = await fulfillManualAccountDeletionWithDeps(
      ADMIN_ID,
      USER_ID,
      "Verified request from support@njikotrade.com ticket #104",
      enabledManualDeps,
    );
    expect(res).toEqual({
      ok: true,
      status: "completed",
      idempotent: false,
      deletedAccountRef: "del_manual123",
      entitlementSnapshot: { fulfillment_mode: "manual_support" },
    });
    expect(enabledManualDeps.adminManualPrepareRpc).toHaveBeenCalledWith({
      _actor_admin_id: ADMIN_ID,
      _target_user_id: USER_ID,
      _reason: "Verified request from support@njikotrade.com ticket #104",
    });
    expect(enabledManualDeps.removeStorageObjects).toHaveBeenCalledWith(["charts/manual-1.png"]);
    expect(enabledManualDeps.banAndDeleteAuthUser).toHaveBeenCalledWith(USER_ID);
  });

  it("enforces challenge reauth, pilot RLS sync, AMR OAuth binding, affiliate preservation, and null-safe feed/notification handling", () => {
    const sql0035 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0035_account_deletion_and_retention.sql"),
      "utf8",
    );
    expect(sql0035).not.toContain("COALESCE(s.refreshed_at, s.created_at)");
    expect(sql0035).not.toContain("max_messages_per_hour");
    expect(sql0035).toContain("max_messages_per_day");
    expect(sql0035).toContain("_dm_actor_pair_allowed");
    expect(sql0035).toContain("auth.mfa_amr_claims");
    expect(sql0035).toContain("affiliate_commissions");
    expect(sql0035).toContain("pending_sender_id");
    expect(sql0035).toContain("admin_manual_prepare_and_scrub");
    expect(sql0035).toContain("manual_deletion_enabled");
    expect(sql0035).toContain("manual_deletion_disabled");
    expect(sql0035).toContain("account_deletion_reauth_challenges");
    expect(sql0035).toContain("_dm_realtime_can_select_thread");
    expect(sql0035).toContain("trades block deleting select");
    expect(sql0035).toContain("storage block deleting all");
    expect(sql0035).toContain("REDACTED_SETTLED");
    expect(sql0035).toContain("legal_hold");
    expect(sql0035).toContain("auth_verify_active_request");
    expect(sql0035).toContain("admin_get_account_deletion_job");
    expect(sql0035).toContain("admin_list_account_deletion_jobs");
    expect(sql0035).toContain("LEFT JOIN public.profiles p ON p.id = cp.user_id");
    expect(sql0035).toContain("LEFT JOIN public.profiles p ON p.id = t.user_id");

    const fnSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/account-deletion.functions.ts"),
      "utf8",
    );
    expect(fnSrc).toContain("issueAccountDeletionReauthChallenge");
    expect(fnSrc).toContain("confirmAccountDeletionReauthChallenge");
    expect(fnSrc).toContain("adminRecoverAccountDeletion");
    expect(fnSrc).toContain("adminFulfillManualAccountDeletion");
    expect(fnSrc).toContain("requireAdminStepUp");

    const dmServerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/dm.server.ts"),
      "utf8",
    );
    expect(dmServerSrc).toContain(".filter((id): id is string => Boolean(id))");

    const sql0038 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0038_sync_stage_b_realtime_and_preview.sql"),
      "utf8",
    );
    expect(sql0038).toContain("_dm_realtime_can_select_thread");
    expect(sql0038).toContain("account_get_deletion_preview");
    expect(sql0038).toContain("pending_creator_payouts_ngn");
    expect(sql0038).toContain("pending_affiliate_commissions_ngn");

    const settingsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/settings.tsx"),
      "utf8",
    );
    expect(settingsSrc).toContain("AccountDeletionCard");
    expect(settingsSrc).toContain("clearPendingDeletionOAuthReauth");

    const adminSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/admin.tsx"),
      "utf8",
    );
    expect(adminSrc).toContain("AccountDeletionAdminCard");

    const cardSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/AccountDeletionCard.tsx"),
      "utf8",
    );
    expect(cardSrc).toContain("getAccountDeletionPreview");
    expect(cardSrc).toContain("issueAccountDeletionReauthChallenge");
    expect(cardSrc).toContain("confirmAccountDeletionReauthChallenge");
    expect(cardSrc).toContain("requestAccountDeletion");
    expect(cardSrc).toContain("signInWithGoogleNative");
    expect(cardSrc).toContain("support@njikotrade.com");

    const adminCardSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/admin/AccountDeletionAdminCard.tsx"),
      "utf8",
    );
    expect(adminCardSrc).toContain("adminListAccountDeletionJobs");
    expect(adminCardSrc).toContain("adminRecoverAccountDeletion");
    expect(adminCardSrc).toContain("adminFulfillManualAccountDeletion");
    expect(adminCardSrc).toContain("2555");
    expect(adminCardSrc).toContain("365");
  });

  it("handles Google OAuth deletion return navigation strictly per user and challenge TTL", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      const {
        savePendingDeletionOAuthReauth,
        peekPendingDeletionOAuthReturnTarget,
        clearPendingDeletionOAuthReauth,
        buildGoogleOAuthReauthOptions,
      } = await import("@/lib/account-deletion-reauth");

      expect(peekPendingDeletionOAuthReturnTarget(USER_ID)).toBeNull();
      savePendingDeletionOAuthReauth({
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
        actorUserId: USER_ID,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(peekPendingDeletionOAuthReturnTarget(USER_ID)).toEqual({
        to: "/settings",
        search: { deletion_reauth: "google" },
      });

      // Mismatched user clears pending challenge and falls back to normal login route
      expect(peekPendingDeletionOAuthReturnTarget(ADMIN_ID)).toBeNull();
      expect(peekPendingDeletionOAuthReturnTarget(USER_ID)).toBeNull();

      // Expired challenge returns null
      savePendingDeletionOAuthReauth({
        challengeId: CHALLENGE_ID,
        challengeNonce: CHALLENGE_NONCE,
        actorUserId: USER_ID,
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
      });
      expect(peekPendingDeletionOAuthReturnTarget(USER_ID)).toBeNull();

      clearPendingDeletionOAuthReauth();
      expect(buildGoogleOAuthReauthOptions("https://njikotrade.com/auth/callback")).toEqual({
        redirectTo: "https://njikotrade.com/auth/callback",
        queryParams: { prompt: "consent select_account" },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves ordinary native Google login options while supporting explicit reauth prompts", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.resetModules();
    const { supabase } = await import("@/integrations/supabase/client");
    const spy = vi.spyOn(supabase.auth, "signInWithOAuth").mockResolvedValue({
      data: { provider: "google", url: "https://accounts.google.com/o/oauth2/auth" },
      error: null,
    } as never);
    try {
      const { signInWithGoogleNative, NATIVE_WEB_BRIDGE } = await import("@/lib/native-oauth");
      await signInWithGoogleNative();
      expect(spy).toHaveBeenNthCalledWith(1, {
        provider: "google",
        options: { redirectTo: NATIVE_WEB_BRIDGE },
      });

      await signInWithGoogleNative({ reauthPrompt: true });
      expect(spy).toHaveBeenNthCalledWith(2, {
        provider: "google",
        options: {
          redirectTo: NATIVE_WEB_BRIDGE,
          queryParams: { prompt: "consent select_account" },
        },
      });
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
