import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type {
  AdminAuditLogEntry,
  AdminAuditOutcome,
  AdminPayoutStatusFilter,
  AdminResolvePayoutStatus,
  AdminTradeFilter,
  AdminTradeStatus,
  AiPromptDetail,
  AiPromptMeta,
  CommunityLinksPayload,
  PaymentMethodFlagsPatch,
  PinChangeResult,
  StepUpIssueResult,
  StepUpStatus,
} from "@/lib/admin-security.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const StepUpInputSchema = z.object({
  stepUpToken: z.string().max(256).optional(),
});

const IssueStepUpSchema = z.object({
  pin: z.string().min(1).max(32),
});

const RevokeStepUpSchema = z.object({
  token: z.string().max(256).nullable().optional(),
});

const ChangePinSchema = z.object({
  newPin: z.string().regex(/^\d{6}$/, "New PIN must be 6 digits"),
  currentPin: z.string().min(1).max(32).nullable().optional(),
});

const ListAuditLogsSchema = StepUpInputSchema.extend({
  limit: z.number().int().min(1).max(200).optional(),
});

const PromptIdSchema = StepUpInputSchema.extend({
  id: z.string().uuid(),
});

const SavePromptSchema = StepUpInputSchema.extend({
  id: z.string().uuid().optional(),
  versionLabel: z.string().min(1).max(120),
  content: z.string().min(1).max(200_000),
});

const ListUsersSchema = StepUpInputSchema.extend({
  search: z.string().max(120).nullable().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const AdjustCreditsSchema = StepUpInputSchema.extend({
  userId: z.string().uuid(),
  delta: z.number().int().min(-1_000_000).max(1_000_000),
  description: z.string().max(300).nullable().optional(),
});

const ResetFreeScansSchema = StepUpInputSchema.extend({
  userId: z.string().uuid(),
  count: z.number().int().min(0).max(100).optional(),
});

const UserIdActionSchema = StepUpInputSchema.extend({
  userId: z.string().uuid(),
});

const SetCreatorFlagsSchema = StepUpInputSchema.extend({
  userId: z.string().uuid(),
  creatorAccess: z.boolean().nullable().optional(),
  payoutApproved: z.boolean().nullable().optional(),
});

const ListTradesSchema = StepUpInputSchema.extend({
  filter: z.enum(["All", "OPEN", "PENDING", "WIN", "LOSS", "BE", "VOID"]).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
});

const TradeEvidenceSchema = StepUpInputSchema.extend({
  tradeId: z.string().uuid(),
});

const SetTradeStatusSchema = StepUpInputSchema.extend({
  tradeId: z.string().uuid(),
  status: z.enum(["PENDING", "WIN", "LOSS", "BE", "VOID", "OPEN"]),
});

const ListPayoutsSchema = StepUpInputSchema.extend({
  status: z.enum(["pending", "paid", "rejected", "all"]).nullable().optional(),
});

const ResolvePayoutSchema = StepUpInputSchema.extend({
  payoutId: z.string().uuid(),
  status: z.enum(["paid", "rejected"]),
  note: z.string().max(500).nullable().optional(),
});

const SavePaymentMethodFlagsSchema = StepUpInputSchema.extend({
  patch: z.object({
    usd_enabled: z.boolean().optional(),
    usdt_enabled: z.boolean().optional(),
  }),
});

const SaveCreatorRevenueShareSchema = StepUpInputSchema.extend({
  pct: z.number().min(0).max(100),
});

const SaveCommunityLinksSchema = StepUpInputSchema.extend({
  payload: z.object({
    whatsapp_url: z.string().max(500).nullable().optional(),
    telegram_url: z.string().max(500).nullable().optional(),
    youtube_url: z.string().max(500).nullable().optional(),
    instagram_url: z.string().max(500).nullable().optional(),
    tiktok_url: z.string().max(500).nullable().optional(),
    x_url: z.string().max(500).nullable().optional(),
    support_whatsapp_url: z.string().max(500).nullable().optional(),
    support_telegram_url: z.string().max(500).nullable().optional(),
  }),
});

// ---------------------------------------------------------------------------
// Step-up & PIN
// ---------------------------------------------------------------------------

export const getAdminStepUpStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { getAdminStepUpStatusServer } = await import("@/lib/admin-security.server");
    return getAdminStepUpStatusServer(context.userId);
  });

export const issueAdminStepUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => IssueStepUpSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { issueAdminStepUpServer } = await import("@/lib/admin-security.server");
    return issueAdminStepUpServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      pin: data.pin,
    });
  });

export const revokeAdminStepUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => RevokeStepUpSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { revokeAdminStepUpServer } = await import("@/lib/admin-security.server");
    return revokeAdminStepUpServer({
      actorUserId: context.userId,
      token: data.token ?? null,
    });
  });

export const changeAdminPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ChangePinSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { changeAdminPinServer } = await import("@/lib/admin-security.server");
    return changeAdminPinServer({
      actorUserId: context.userId,
      newPin: data.newPin,
      currentPin: data.currentPin ?? null,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const listAdminAuditLogs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ListAuditLogsSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { listAdminAuditLogsServer } = await import("@/lib/admin-security.server");
    return listAdminAuditLogsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      limit: data.limit,
    });
  });

// ---------------------------------------------------------------------------
// Protected AI Prompts
// ---------------------------------------------------------------------------

export const listAiPrompts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { listAiPromptsServer } = await import("@/lib/admin-security.server");
    return listAiPromptsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    });
  });

export const getAiPromptForEdit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PromptIdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { getAiPromptForEditServer } = await import("@/lib/admin-security.server");
    return getAiPromptForEditServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
    });
  });

export const saveAiPromptVersion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SavePromptSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveAiPromptVersionServer } = await import("@/lib/admin-security.server");
    return saveAiPromptVersionServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
      versionLabel: data.versionLabel,
      content: data.content,
    });
  });

export const activateAiPromptVersion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PromptIdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { activateAiPromptVersionServer } = await import("@/lib/admin-security.server");
    return activateAiPromptVersionServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
    });
  });

// ---------------------------------------------------------------------------
// Protected Admin Operations
// ---------------------------------------------------------------------------

export const adminListUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ListUsersSchema.parse(d))
  .handler(async ({ data, context }): Promise<Record<string, string | number | boolean | null>[]> => {
    const { adminListUsersServer } = await import("@/lib/admin-security.server");
    return (await adminListUsersServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      search: data.search,
      limit: data.limit,
    })) as Record<string, string | number | boolean | null>[];
  });

export const adjustUserCredits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => AdjustCreditsSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { adjustUserCreditsServer } = await import("@/lib/admin-security.server");
    return adjustUserCreditsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      userId: data.userId,
      delta: data.delta,
      description: data.description,
    });
  });

export const adminResetFreeScans = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ResetFreeScansSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { adminResetFreeScansServer } = await import("@/lib/admin-security.server");
    return adminResetFreeScansServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      userId: data.userId,
      count: data.count,
    });
  });

export const grantAdminRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UserIdActionSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { grantAdminRoleServer } = await import("@/lib/admin-security.server");
    return grantAdminRoleServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      userId: data.userId,
    });
  });

export const adminSetCreatorFlags = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SetCreatorFlagsSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { adminSetCreatorFlagsServer } = await import("@/lib/admin-security.server");
    return adminSetCreatorFlagsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      userId: data.userId,
      creatorAccess: data.creatorAccess,
      payoutApproved: data.payoutApproved,
    });
  });

export const adminListTrades = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ListTradesSchema.parse(d))
  .handler(async ({ data, context }): Promise<Record<string, string | number | boolean | null>[]> => {
    const { adminListTradesServer } = await import("@/lib/admin-security.server");
    return (await adminListTradesServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      filter: data.filter,
      limit: data.limit,
      offset: data.offset,
    })) as Record<string, string | number | boolean | null>[];
  });

export const adminGetTradeEvidenceUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => TradeEvidenceSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { adminGetTradeEvidenceUrlServer } = await import("@/lib/admin-security.server");
    return adminGetTradeEvidenceUrlServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      tradeId: data.tradeId,
    });
  });

export const setTradeStatusAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SetTradeStatusSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { setTradeStatusAdminServer } = await import("@/lib/admin-security.server");
    return setTradeStatusAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      tradeId: data.tradeId,
      status: data.status,
    });
  });

export const adminListPayouts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ListPayoutsSchema.parse(d))
  .handler(async ({ data, context }): Promise<Record<string, string | number | boolean | null>[]> => {
    const { adminListPayoutsServer } = await import("@/lib/admin-security.server");
    return (await adminListPayoutsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      status: data.status,
    })) as Record<string, string | number | boolean | null>[];
  });

export const adminResolvePayout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ResolvePayoutSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { adminResolvePayoutServer } = await import("@/lib/admin-security.server");
    return adminResolvePayoutServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      payoutId: data.payoutId,
      status: data.status,
      note: data.note,
    });
  });

export const adminListUnresolvedTrades = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d))
  .handler(async ({ data, context }): Promise<Record<string, string | number | boolean | null>[]> => {
    const { adminListUnresolvedTradesServer } = await import("@/lib/admin-security.server");
    return (await adminListUnresolvedTradesServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    })) as Record<string, string | number | boolean | null>[];
  });

export const flagUnresolvedTradesAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { flagUnresolvedTradesAdminServer } = await import("@/lib/admin-security.server");
    return flagUnresolvedTradesAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    });
  });

export const savePaymentMethodFlags = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SavePaymentMethodFlagsSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { savePaymentMethodFlagsServer } = await import("@/lib/admin-security.server");
    return savePaymentMethodFlagsServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      patch: data.patch,
    });
  });

export const saveCreatorRevenueShare = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveCreatorRevenueShareSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveCreatorRevenueShareServer } = await import("@/lib/admin-security.server");
    return saveCreatorRevenueShareServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      pct: data.pct,
    });
  });

export const saveCommunityLinks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveCommunityLinksSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveCommunityLinksServer } = await import("@/lib/admin-security.server");
    return saveCommunityLinksServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      payload: data.payload,
    });
  });

const SaveScanFieldMapSchema = StepUpInputSchema.extend({
  mapping: z.record(z.string(), z.string()),
});

const SaveMinStopSchema = StepUpInputSchema.extend({
  minStopXauusd: z.number().min(0).max(100_000),
  minStopBtcusd: z.number().min(0).max(100_000),
});

const SaveMonetizationSchema = StepUpInputSchema.extend({
  gateEnabled: z.boolean(),
  dailyFreeScans: z.number().int().min(0).max(1000),
  dailyAdUnlocks: z.number().int().min(0).max(1000),
});

const SaveAdNetworkSchema = StepUpInputSchema.extend({
  network: z.string().min(1).max(60),
  enabled: z.boolean(),
  credentials: z.record(z.string(), z.string()),
});

const SaveSocialLinkSchema = StepUpInputSchema.extend({
  platform: z.string().min(1).max(60),
  url: z.string().max(500).nullable(),
  channelId: z.string().max(120).nullable().optional(),
  includeChannel: z.boolean().optional(),
});

const SaveTutorialLinkSchema = StepUpInputSchema.extend({
  id: z.string().uuid().nullable().optional(),
  title: z.string().min(1).max(200),
  url: z.string().min(1).max(500),
  description: z.string().max(1000).nullable().optional(),
  topic: z.string().max(120).nullable().optional(),
  duration: z.string().max(60).nullable().optional(),
  sortOrder: z.number().int().min(-10000).max(100000).optional(),
});

const IdActionSchema = StepUpInputSchema.extend({
  id: z.string().uuid(),
});

const ReorderTutorialSchema = StepUpInputSchema.extend({
  id: z.string().uuid(),
  sortOrder: z.number().int().min(-10000).max(100000),
});

export const getScanFieldMapAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d))
  .handler(async ({ data, context }): Promise<Record<string, string>> => {
    const { getScanFieldMapAdminServer } = await import("@/lib/admin-security.server");
    return getScanFieldMapAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    });
  });

export const saveScanFieldMapAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveScanFieldMapSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveScanFieldMapAdminServer } = await import("@/lib/admin-security.server");
    return saveScanFieldMapAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      mapping: data.mapping,
    });
  });

export const saveMinStopSettingsAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveMinStopSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveMinStopSettingsAdminServer } = await import("@/lib/admin-security.server");
    return saveMinStopSettingsAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      minStopXauusd: data.minStopXauusd,
      minStopBtcusd: data.minStopBtcusd,
    });
  });

export const saveMonetizationSettingsAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveMonetizationSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveMonetizationSettingsAdminServer } = await import("@/lib/admin-security.server");
    return saveMonetizationSettingsAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      gateEnabled: data.gateEnabled,
      dailyFreeScans: data.dailyFreeScans,
      dailyAdUnlocks: data.dailyAdUnlocks,
    });
  });

export const saveAdNetworkAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveAdNetworkSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveAdNetworkAdminServer } = await import("@/lib/admin-security.server");
    return saveAdNetworkAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      network: data.network,
      enabled: data.enabled,
      credentials: data.credentials,
    });
  });

export const saveSocialLinkAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveSocialLinkSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveSocialLinkAdminServer } = await import("@/lib/admin-security.server");
    return saveSocialLinkAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      platform: data.platform,
      url: data.url,
      channelId: data.channelId,
      includeChannel: data.includeChannel,
    });
  });

export const saveTutorialLinkAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveTutorialLinkSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveTutorialLinkAdminServer } = await import("@/lib/admin-security.server");
    return saveTutorialLinkAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
      title: data.title,
      url: data.url,
      description: data.description,
      topic: data.topic,
      duration: data.duration,
      sortOrder: data.sortOrder,
    });
  });

export const deleteTutorialLinkAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => IdActionSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { deleteTutorialLinkAdminServer } = await import("@/lib/admin-security.server");
    return deleteTutorialLinkAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
    });
  });

export const reorderTutorialLinkAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ReorderTutorialSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { reorderTutorialLinkAdminServer } = await import("@/lib/admin-security.server");
    return reorderTutorialLinkAdminServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
      id: data.id,
      sortOrder: data.sortOrder,
    });
  });
