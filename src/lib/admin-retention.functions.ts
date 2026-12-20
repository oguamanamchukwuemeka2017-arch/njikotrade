import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type {
  ActivityMetrics,
  AdminCampaignDeliveryRow,
  AdminCampaignRow,
  AffiliateCommissionRow,
  AffiliateProfileRow,
  CampaignAudienceKey,
  CampaignChannel,
  CampaignKind,
  CampaignStatus,
  CampaignTemplateDef,
  CohortRow,
  ReferralLedgerItem,
  ReferralProgramSettingsRow,
  RetentionAndChurnMetrics,
  RetentionOverviewResult,
  RetentionSegmentKey,
  SegmentPreviewUser,
  SegmentSummary,
} from "@/lib/admin-retention.server";
export type {
  OfficialCampaignStats,
  OfficialInboxThreadSummary,
} from "@/lib/official-messaging.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const StepUpInputSchema = z.object({
  stepUpToken: z.string().max(256).optional(),
});

const SegmentKeySchema = z.enum([
  "newly_registered",
  "never_scanned",
  "unused_free_scans",
  "partial_free_scans",
  "completed_free_scans",
  "never_purchased",
  "active_subscribers",
  "expiring_subscribers",
  "expired_subscribers",
  "former_paying",
  "repeat_buyers",
  "inactive_7d",
  "inactive_14d",
  "inactive_30d",
  "inactive_60d",
  "active_community",
]);

const CampaignAudienceKeySchema = z.enum([
  "all_eligible",
  "newly_registered",
  "never_scanned",
  "unused_free_scans",
  "partial_free_scans",
  "completed_free_scans",
  "never_purchased",
  "active_subscribers",
  "expiring_subscribers",
  "expired_subscribers",
  "former_paying",
  "repeat_buyers",
  "inactive_7d",
  "inactive_14d",
  "inactive_30d",
  "inactive_60d",
  "active_community",
]);

const SegmentPreviewSchema = StepUpInputSchema.extend({
  segmentKey: SegmentKeySchema,
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(50).optional(),
});

const SaveCampaignSchema = StepUpInputSchema.extend({
  id: z.string().uuid().optional(),
  kind: z.enum(["reactivation", "engagement"]),
  templateKey: z.string().min(1).max(100),
  name: z.string().min(1).max(160),
  channel: z.enum(["email", "push", "in_app", "official_dm"]),
  segmentKey: CampaignAudienceKeySchema,
  subject: z.string().max(240).nullable().optional(),
  body: z.string().min(1).max(5000),
  status: z.enum(["draft", "paused", "cancelled"]),
  isTransactional: z.boolean(),
  testMode: z.literal(true).optional(),
  scheduledFor: z.string().max(64).nullable().optional(),
  frequencyCapHours: z.number().int().min(0).max(720),
  quietHoursStart: z.number().int().min(0).max(23),
  quietHoursEnd: z.number().int().min(0).max(23),
});

const PreviewAudienceSchema = StepUpInputSchema.extend({
  campaignId: z.string().uuid().optional(),
  segmentKey: CampaignAudienceKeySchema,
  channel: z.enum(["email", "push", "in_app", "official_dm"]),
  isTransactional: z.boolean(),
  frequencyCapHours: z.number().int().min(0).max(720),
  quietHoursStart: z.number().int().min(0).max(23),
  quietHoursEnd: z.number().int().min(0).max(23),
});

const CampaignIdSchema = StepUpInputSchema.extend({
  campaignId: z.string().uuid(),
});

const ReferralOverviewSchema = StepUpInputSchema.extend({
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(50).optional(),
});

const SaveReferralSettingsSchema = StepUpInputSchema.extend({
  proposedAffiliateCommissionPct: z.number().min(0).max(50),
  affiliateRulesActive: z.literal(false),
});

const SaveAffiliateProfileSchema = StepUpInputSchema.extend({
  affiliateCode: z.string().min(2).max(40),
  displayName: z.string().min(1).max(120),
  status: z.enum(["draft", "active", "paused"]),
  proposedCommissionPct: z.number().min(0).max(50),
  commissionActive: z.literal(false).optional(),
  notes: z.string().max(500).nullable().optional(),
});

const ReviewCommissionSchema = StepUpInputSchema.extend({
  commissionId: z.string().uuid(),
  status: z.enum(["approved", "rejected", "void"]),
  reviewNote: z.string().max(500).nullable().optional(),
});

// ---------------------------------------------------------------------------
// Workstream C: Retention Center
// ---------------------------------------------------------------------------

export const getRetentionOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { getRetentionOverviewServer } = await import("@/lib/admin-retention.server");
    return getRetentionOverviewServer(context.userId, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const getRetentionSegmentPreview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SegmentPreviewSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { getRetentionSegmentPreviewServer } = await import("@/lib/admin-retention.server");
    return getRetentionSegmentPreviewServer(
      context.userId,
      { segmentKey: data.segmentKey, page: data.page, pageSize: data.pageSize },
      { stepUpToken: data.stepUpToken, authSessionId: getAuthSessionId(context.claims) },
    );
  });

// ---------------------------------------------------------------------------
// Workstream G & H: Reactivation & Engagement Center
// ---------------------------------------------------------------------------

export const listCampaignsAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { listCampaignsAdminServer } = await import("@/lib/admin-retention.server");
    return listCampaignsAdminServer(context.userId, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const saveCampaignDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveCampaignSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveCampaignDraftServer } = await import("@/lib/admin-retention.server");
    const { stepUpToken, ...payload } = data;
    return saveCampaignDraftServer(context.userId, payload, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const previewCampaignAudience = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PreviewAudienceSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { previewCampaignAudienceServer } = await import("@/lib/admin-retention.server");
    const { stepUpToken, ...payload } = data;
    return previewCampaignAudienceServer(context.userId, payload, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const simulateTestDelivery = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CampaignIdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { simulateTestDeliveryServer } = await import("@/lib/admin-retention.server");
    return simulateTestDeliveryServer(context.userId, data.campaignId, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const cancelCampaignAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CampaignIdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { cancelCampaignAdminServer } = await import("@/lib/admin-retention.server");
    return cancelCampaignAdminServer(context.userId, data.campaignId, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

const ApproveCampaignSchema = StepUpInputSchema.extend({
  campaignId: z.string().uuid(),
  approvalStatus: z.enum(["approved", "rejected"]),
  batchSize: z.number().int().min(1).max(200).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
});

export const approveCampaignDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ApproveCampaignSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { approveCampaignDraftServer } = await import("@/lib/admin-retention.server");
    return approveCampaignDraftServer(
      context.userId,
      {
        campaignId: data.campaignId,
        approvalStatus: data.approvalStatus,
        batchSize: data.batchSize,
        maxRetries: data.maxRetries,
      },
      {
        stepUpToken: data.stepUpToken,
        authSessionId: getAuthSessionId(context.claims),
      },
    );
  });

// ---------------------------------------------------------------------------
// Workstream I: Referral & Affiliate Center
// ---------------------------------------------------------------------------

export const getReferralAffiliateOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ReferralOverviewSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { getReferralAffiliateOverviewServer } = await import("@/lib/admin-retention.server");
    return getReferralAffiliateOverviewServer(
      context.userId,
      { page: data.page, pageSize: data.pageSize },
      { stepUpToken: data.stepUpToken, authSessionId: getAuthSessionId(context.claims) },
    );
  });

export const saveReferralProgramSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveReferralSettingsSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveReferralProgramSettingsServer } = await import("@/lib/admin-retention.server");
    const { stepUpToken, ...payload } = data;
    return saveReferralProgramSettingsServer(context.userId, payload, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const saveAffiliateProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveAffiliateProfileSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { saveAffiliateProfileServer } = await import("@/lib/admin-retention.server");
    const { stepUpToken, ...payload } = data;
    return saveAffiliateProfileServer(context.userId, payload, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const reviewAffiliateCommission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ReviewCommissionSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { reviewAffiliateCommissionServer } = await import("@/lib/admin-retention.server");
    const { stepUpToken, ...payload } = data;
    return reviewAffiliateCommissionServer(context.userId, payload, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

// ---------------------------------------------------------------------------
// MK-04: Official NjikoTrade Messaging & Admin Inbox
// ---------------------------------------------------------------------------

const OfficialOverviewSchema = StepUpInputSchema.extend({
  limit: z.number().int().min(10).max(100).optional(),
});

const OfficialThreadSchema = StepUpInputSchema.extend({
  threadId: z.string().uuid(),
});

const OfficialDispatchSchema = StepUpInputSchema.extend({
  campaignId: z.string().uuid(),
  mode: z.enum(["live", "test"]),
  recipientIds: z.array(z.string().uuid()).max(10).optional(),
  batchSize: z.number().int().min(1).max(100).optional(),
  confirmationPhrase: z.string().min(1).max(100),
});

const CreateLiveOfficialCampaignSchema = StepUpInputSchema.extend({
  kind: z.enum(["reactivation", "engagement"]),
  templateKey: z.string().min(1).max(80),
  name: z.string().min(2).max(120),
  segmentKey: CampaignAudienceKeySchema,
  subject: z.string().max(160).nullable().optional(),
  body: z.string().min(1).max(1000),
  isTransactional: z.boolean(),
  frequencyCapHours: z.number().int().min(0).max(720),
  quietHoursStart: z.number().int().min(0).max(23),
  quietHoursEnd: z.number().int().min(0).max(23),
});

const SetOfficialKillSwitchSchema = StepUpInputSchema.extend({
  enabled: z.boolean(),
  reason: z.string().max(240).optional(),
});

const OfficialReplySchema = StepUpInputSchema.extend({
  threadId: z.string().uuid(),
  body: z.string().trim().min(1).max(1000),
  clientMsgId: z.string().uuid().optional(),
});

export const getOfficialInboxOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => OfficialOverviewSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { getOfficialInboxOverviewServer } = await import("@/lib/official-messaging.server");
    return getOfficialInboxOverviewServer(
      context.userId,
      { limit: data.limit },
      { stepUpToken: data.stepUpToken, authSessionId: getAuthSessionId(context.claims) },
    );
  });

export const getOfficialThreadMessagesAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => OfficialThreadSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { getOfficialThreadMessagesAdminServer } = await import(
      "@/lib/official-messaging.server"
    );
    return getOfficialThreadMessagesAdminServer(context.userId, data.threadId, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const dispatchOfficialAnnouncementAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => OfficialDispatchSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { dispatchOfficialAnnouncementServer } = await import(
      "@/lib/official-messaging.server"
    );
    return dispatchOfficialAnnouncementServer(
      context.userId,
      {
        campaignId: data.campaignId,
        mode: data.mode,
        recipientIds: data.recipientIds,
        batchSize: data.batchSize,
        confirmationPhrase: data.confirmationPhrase,
      },
      { stepUpToken: data.stepUpToken, authSessionId: getAuthSessionId(context.claims) },
    );
  });

export const createLiveOfficialCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateLiveOfficialCampaignSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { createLiveOfficialCampaignServer } = await import("@/lib/official-messaging.server");
    const { stepUpToken, ...payload } = data;
    return createLiveOfficialCampaignServer(context.userId, payload, {
      stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

export const setOfficialBroadcastKillSwitch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SetOfficialKillSwitchSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { setOfficialBroadcastKillSwitchServer } = await import("@/lib/official-messaging.server");
    return setOfficialBroadcastKillSwitchServer(
      context.userId,
      { enabled: data.enabled, reason: data.reason },
      { stepUpToken: data.stepUpToken, authSessionId: getAuthSessionId(context.claims) },
    );
  });

export const replyOfficialInboxThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => OfficialReplySchema.parse(d))
  .handler(async ({ data, context }) => {
    const { replyOfficialInboxThreadServer } = await import("@/lib/official-messaging.server");
    return replyOfficialInboxThreadServer(
      context.userId,
      { threadId: data.threadId, body: data.body, clientMsgId: data.clientMsgId },
      { stepUpToken: data.stepUpToken, authSessionId: getAuthSessionId(context.claims) },
    );
  });
