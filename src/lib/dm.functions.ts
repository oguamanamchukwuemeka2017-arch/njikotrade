import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  DmAdminListReportsInput,
  DmBlockInput,
  DmListMessagesInput,
  DmListThreadsInput,
  DmMarkReadInput,
  DmResolveRecipientInput,
  DmRespondRequestInput,
  DmSendMessageInput,
  DmStartThreadInput,
  DmSubmitReportInput,
  DmThreadContextInput,
  DmUpdatePrivacyInput,
} from "@/lib/dm";

const UnblockInput = z.object({
  targetUserId: z.string().uuid(),
});

const AdminDmReportViewInput = z.object({
  stepUpToken: z.string().max(256).optional(),
  reportId: z.string().uuid(),
});

const AdminDmReportResolveInput = z.object({
  stepUpToken: z.string().max(256).optional(),
  reportId: z.string().uuid(),
  status: z.enum(["reviewing", "resolved_action", "dismissed"]),
  resolutionNote: z.string().max(500).nullable().optional(),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

export const dmGetFeatureStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { isDmFeatureEnabledServer } = await import("@/lib/dm.server");
  let callerUserId: string | null = null;
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const req = getRequest();
    const authHeader = req?.headers?.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token.split(".").length === 3 && process.env.SUPABASE_URL && (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY)) {
        const { createClient } = await import("@supabase/supabase-js");
        const key =
          process.env.SUPABASE_PUBLISHABLE_KEY ||
          process.env.SUPABASE_ANON_KEY ||
          process.env.VITE_SUPABASE_PUBLISHABLE_KEY!;
        const client = createClient(process.env.SUPABASE_URL, key, {
          global: { headers: { Authorization: `Bearer ${token}` } },
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data } = await client.auth.getClaims(token);
        if (data?.claims?.sub) callerUserId = String(data.claims.sub);
      }
    }
  } catch {
    callerUserId = null;
  }
  return isDmFeatureEnabledServer(callerUserId);
});

export const dmGetUnreadSummary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({}).parse(raw ?? {}))
  .handler(async ({ context }) => {
    const { createSupabaseDmDeps, dmGetUnreadSummaryWithDeps } = await import("@/lib/dm.server");
    return dmGetUnreadSummaryWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      await createSupabaseDmDeps(),
    );
  });

export const dmGetThreadContext = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmThreadContextInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmGetThreadContextWithDeps } = await import("@/lib/dm.server");
    return dmGetThreadContextWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmResolveRecipientThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmResolveRecipientInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmResolveRecipientThreadWithDeps } = await import("@/lib/dm.server");
    return dmResolveRecipientThreadWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmStartOrRequestThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmStartThreadInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmStartOrRequestThreadWithDeps } = await import("@/lib/dm.server");
    return dmStartOrRequestThreadWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmSendMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmSendMessageInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmSendMessageWithDeps } = await import("@/lib/dm.server");
    return dmSendMessageWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmListThreads = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmListThreadsInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmListThreadsCursorWithDeps } = await import("@/lib/dm.server");
    return dmListThreadsCursorWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmListMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmListMessagesInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmListMessagesCursorWithDeps } = await import("@/lib/dm.server");
    return dmListMessagesCursorWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmRespondToRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmRespondRequestInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmRespondToRequestWithDeps } = await import("@/lib/dm.server");
    return dmRespondToRequestWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmMarkThreadRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmMarkReadInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmMarkThreadReadWithDeps } = await import("@/lib/dm.server");
    return dmMarkThreadReadWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmBlockUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmBlockInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmBlockUserWithDeps } = await import("@/lib/dm.server");
    return dmBlockUserWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmUnblockUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => UnblockInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmUnblockUserWithDeps } = await import("@/lib/dm.server");
    return dmUnblockUserWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data.targetUserId,
      await createSupabaseDmDeps(),
    );
  });

export const dmListBlockedUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({}).parse(raw ?? {}))
  .handler(async ({ context }) => {
    const { createSupabaseDmDeps, dmListBlockedUsersWithDeps } = await import("@/lib/dm.server");
    return dmListBlockedUsersWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      await createSupabaseDmDeps(),
    );
  });

export const dmSubmitReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmSubmitReportInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmSubmitReportWithDeps } = await import("@/lib/dm.server");
    return dmSubmitReportWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const dmGetPrivacySettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => z.object({}).parse(raw ?? {}))
  .handler(async ({ context }) => {
    const { createSupabaseDmDeps, dmGetPrivacySettingsWithDeps } = await import("@/lib/dm.server");
    return dmGetPrivacySettingsWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      await createSupabaseDmDeps(),
    );
  });

export const dmUpdatePrivacySettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmUpdatePrivacyInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { createSupabaseDmDeps, dmUpdatePrivacySettingsWithDeps } = await import("@/lib/dm.server");
    return dmUpdatePrivacySettingsWithDeps(
      context.userId,
      getAuthSessionId(context.claims),
      data,
      await createSupabaseDmDeps(),
    );
  });

export const adminListDmReports = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => DmAdminListReportsInput.parse(raw ?? {}))
  .handler(async ({ data, context }) => {
    const { adminListDmReportsServer, createSupabaseAdminDmReportDeps } = await import(
      "@/lib/dm.server"
    );
    return adminListDmReportsServer(
      {
        actorUserId: context.userId,
        authSessionId: getAuthSessionId(context.claims),
        stepUpToken: data.stepUpToken,
        status: data.status,
        limit: data.limit,
      },
      await createSupabaseAdminDmReportDeps(),
    );
  });

export const adminGetDmReportEvidence = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => AdminDmReportViewInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { adminGetDmReportEvidenceServer, createSupabaseAdminDmReportDeps } = await import(
      "@/lib/dm.server"
    );
    return adminGetDmReportEvidenceServer(
      {
        actorUserId: context.userId,
        authSessionId: getAuthSessionId(context.claims),
        stepUpToken: data.stepUpToken,
        reportId: data.reportId,
      },
      await createSupabaseAdminDmReportDeps(),
    );
  });

export const adminResolveDmReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => AdminDmReportResolveInput.parse(raw))
  .handler(async ({ data, context }) => {
    const { adminResolveDmReportServer, createSupabaseAdminDmReportDeps } = await import(
      "@/lib/dm.server"
    );
    return adminResolveDmReportServer(
      {
        actorUserId: context.userId,
        authSessionId: getAuthSessionId(context.claims),
        stepUpToken: data.stepUpToken,
        reportId: data.reportId,
        status: data.status,
        resolutionNote: data.resolutionNote,
      },
      await createSupabaseAdminDmReportDeps(),
    );
  });
