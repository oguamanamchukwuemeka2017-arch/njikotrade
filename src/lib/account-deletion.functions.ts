import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

export const getAccountDeletionPreview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({}).parse(raw ?? {}))
  .handler(async ({ context }) => {
    const { createSupabaseAccountDeletionDeps, getAccountDeletionPreviewWithDeps } =
      await import("@/lib/account-deletion.server");
    return getAccountDeletionPreviewWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      await createSupabaseAccountDeletionDeps(),
    );
  });

export const issueAccountDeletionReauthChallenge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z.object({ authMethod: z.enum(["password", "email_otp", "google_oauth"]) }).parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { createSupabaseAccountDeletionDeps, issueAccountDeletionReauthChallengeWithDeps } =
      await import("@/lib/account-deletion.server");
    return issueAccountDeletionReauthChallengeWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseAccountDeletionDeps(),
    );
  });

export const confirmAccountDeletionReauthChallenge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        challengeId: z.string().uuid(),
        challengeNonce: z.string().min(16).max(128),
        authMethod: z.enum(["password", "email_otp", "google_oauth"]),
        password: z.string().min(1).max(256).optional(),
        emailOtpToken: z.string().min(4).max(32).optional(),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { createSupabaseAccountDeletionDeps, confirmAccountDeletionReauthChallengeWithDeps } =
      await import("@/lib/account-deletion.server");
    return confirmAccountDeletionReauthChallengeWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseAccountDeletionDeps(),
    );
  });

export const requestAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        confirmationText: z.string().min(1).max(64),
        challengeId: z.string().uuid(),
        challengeNonce: z.string().min(16).max(128),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { createSupabaseAccountDeletionDeps, executeAccountDeletionWithDeps } =
      await import("@/lib/account-deletion.server");
    return executeAccountDeletionWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseAccountDeletionDeps(),
    );
  });

export const adminListAccountDeletionJobs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        stepUpToken: z.string().min(10).max(256),
        status: z
          .enum(["deleting", "storage_cleanup", "auth_cleanup", "completed", "failed_recoverable"])
          .optional(),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { requireAdminStepUp, recordAdminAuditServer } = await import(
      "@/lib/admin-security.server"
    );
    await requireAdminStepUp({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      action: "admin.account_deletion_jobs.list",
      resourceType: "account_deletion_jobs",
    });

    const { createSupabaseAccountDeletionDeps } = await import("@/lib/account-deletion.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const deps = await createSupabaseAccountDeletionDeps();
    const [res, cfgRes] = await Promise.all([
      deps.adminListJobsRpc!({
        _actor_user_id: context.userId,
        _status: data.status ?? null,
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabaseAdmin as any)
        .from("account_retention_config")
        .select(
          "deletion_enabled, manual_deletion_enabled, accounting_retention_days, abuse_evidence_retention_days",
        )
        .eq("id", true)
        .maybeSingle(),
    ]);
    if (res.error) throw new Error(res.error.message);

    const selfServiceEnvEnabled = deps.isFeatureEnabled ? deps.isFeatureEnabled() : false;
    const manualEnvEnabled = deps.isManualDeletionEnabled ? deps.isManualDeletionEnabled() : false;
    const dbDeletionEnabled = Boolean(cfgRes.data?.deletion_enabled);
    const dbManualDeletionEnabled = Boolean(cfgRes.data?.manual_deletion_enabled);

    await recordAdminAuditServer({
      adminUserId: context.userId,
      action: "admin.account_deletion_jobs.list",
      resourceType: "account_deletion_jobs",
      outcome: "success",
      metadata: { status: data.status ?? "all", count: (res.data ?? []).length },
    });

    return {
      ok: true as const,
      jobs: res.data ?? [],
      gates: {
        selfServiceEnvEnabled,
        manualEnvEnabled,
        dbDeletionEnabled,
        dbManualDeletionEnabled,
        selfServiceEnabled: selfServiceEnvEnabled && dbDeletionEnabled,
        manualDeletionEnabled: manualEnvEnabled && dbManualDeletionEnabled,
        accountingRetentionDays: (cfgRes.data?.accounting_retention_days as number | null) ?? null,
        abuseEvidenceRetentionDays:
          (cfgRes.data?.abuse_evidence_retention_days as number | null) ?? null,
      },
    };
  });

export const adminRecoverAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        stepUpToken: z.string().min(10).max(256),
        targetUserId: z.string().uuid(),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { requireAdminStepUp, recordAdminAuditServer } = await import(
      "@/lib/admin-security.server"
    );
    await requireAdminStepUp({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      action: "admin.account_deletion.recover",
      resourceType: "account_deletion_jobs",
      resourceId: data.targetUserId,
    });

    const { createSupabaseAccountDeletionDeps, recoverAccountDeletionWithDeps } = await import(
      "@/lib/account-deletion.server"
    );
    const res = await recoverAccountDeletionWithDeps(
      context.userId,
      data.targetUserId,
      await createSupabaseAccountDeletionDeps(),
    );

    await recordAdminAuditServer({
      adminUserId: context.userId,
      action: "admin.account_deletion.recover",
      resourceType: "account_deletion_jobs",
      resourceId: data.targetUserId,
      outcome: res.ok ? "success" : "failed",
      metadata: res.ok ? { deletedAccountRef: res.deletedAccountRef } : { reason: res.reason },
    });

    return res;
  });

export const adminFulfillManualAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        stepUpToken: z.string().min(10).max(256),
        targetUserId: z.string().uuid(),
        reason: z.string().trim().min(5).max(200),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { requireAdminStepUp, recordAdminAuditServer } = await import(
      "@/lib/admin-security.server"
    );
    await requireAdminStepUp({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      action: "admin.account_deletion.manual_fulfill",
      resourceType: "account_deletion_jobs",
      resourceId: data.targetUserId,
    });

    const { createSupabaseAccountDeletionDeps, fulfillManualAccountDeletionWithDeps } = await import(
      "@/lib/account-deletion.server"
    );
    const res = await fulfillManualAccountDeletionWithDeps(
      context.userId,
      data.targetUserId,
      data.reason,
      await createSupabaseAccountDeletionDeps(),
    );

    await recordAdminAuditServer({
      adminUserId: context.userId,
      action: "admin.account_deletion.manual_fulfill",
      resourceType: "account_deletion_jobs",
      resourceId: data.targetUserId,
      outcome: res.ok ? "success" : "failed",
      metadata: res.ok
        ? { deletedAccountRef: res.deletedAccountRef }
        : { reason: res.reason, recoverable: res.recoverable },
    });

    return res;
  });
