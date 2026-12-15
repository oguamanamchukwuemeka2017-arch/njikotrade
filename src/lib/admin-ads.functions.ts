import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type {
  AdCampaignInput,
  AdCampaignRecord,
  AdCampaignStatus,
  AdPlatform,
  AdsDashboardData,
  AdsPerformanceSummary,
  AdsReportingPeriod,
  CampaignInternalMetrics,
  CampaignPerformanceRow,
  CampaignPlatformMetrics,
  MetaConnectionStatus,
  MetaEventMappingSummary,
} from "@/lib/admin-ads.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const PlatformEnum = z.enum([
  "Facebook",
  "Instagram",
  "Combined Meta",
  "Google",
  "YouTube",
  "TikTok",
  "Influencers",
  "Affiliate",
  "Organic",
  "Other",
]);

const StatusEnum = z.enum(["draft", "active", "paused", "completed", "archived"]);

const PeriodEnum = z.enum(["7d", "30d", "90d", "all"]);

const StepUpInputSchema = z.object({
  stepUpToken: z.string().max(256).optional(),
});

const GetAdsDashboardSchema = z.object({
  period: PeriodEnum.optional(),
});

const AdCampaignPayloadSchema = z.object({
  name: z.string().min(1).max(160),
  platform: PlatformEnum,
  startDate: z.string().max(20).nullable().optional(),
  endDate: z.string().max(20).nullable().optional(),
  budgetNgn: z.number().min(0).max(1_000_000_000),
  actualSpendNgn: z.number().min(0).max(1_000_000_000),
  impressions: z.number().int().min(0).max(2_000_000_000),
  reach: z.number().int().min(0).max(2_000_000_000),
  clicks: z.number().int().min(0).max(2_000_000_000),
  status: StatusEnum,
  utmSource: z.string().max(120).nullable().optional(),
  utmMedium: z.string().max(120).nullable().optional(),
  utmCampaign: z.string().max(120).nullable().optional(),
  utmContent: z.string().max(120).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const CreateAdCampaignSchema = StepUpInputSchema.extend({
  payload: AdCampaignPayloadSchema,
});

const UpdateAdCampaignSchema = StepUpInputSchema.extend({
  id: z.string().uuid(),
  payload: AdCampaignPayloadSchema,
});

const DeleteAdCampaignSchema = StepUpInputSchema.extend({
  id: z.string().uuid(),
});

/** Loads advertising campaigns, separated platform vs internal performance, and Meta Pixel/API status. */
export const getAdsDashboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => GetAdsDashboardSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { getAdsDashboardServer } = await import("@/lib/admin-ads.server");
    return getAdsDashboardServer(context.userId, { period: data.period ?? "all" });
  });

/** Creates a new advertising campaign (requires verified admin step-up PIN). */
export const createAdCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateAdCampaignSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { createAdCampaignServer } = await import("@/lib/admin-ads.server");
    return createAdCampaignServer(context.userId, data.payload, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

/** Updates an existing advertising campaign (requires verified admin step-up PIN). */
export const updateAdCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UpdateAdCampaignSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { updateAdCampaignServer } = await import("@/lib/admin-ads.server");
    return updateAdCampaignServer(context.userId, data.id, data.payload, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });

/** Permanently deletes an advertising campaign (requires verified admin step-up PIN). */
export const deleteAdCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => DeleteAdCampaignSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { deleteAdCampaignServer } = await import("@/lib/admin-ads.server");
    return deleteAdCampaignServer(context.userId, data.id, {
      stepUpToken: data.stepUpToken,
      authSessionId: getAuthSessionId(context.claims),
    });
  });
