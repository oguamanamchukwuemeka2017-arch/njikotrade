import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type {
  AffectedRoiProfile,
  CommunityRoiIntegrityReport,
  HealthThresholdRow,
  InfraUsageSnapshot,
  OperationalAlertRow,
  ProposedRoiAnalysis,
  RoiAnomalyFlag,
  ScanFailureCategory,
  ScannerMonitoringMetrics,
  ScanTrendBucket,
  ServiceCategory,
  ServiceHealthItem,
  ServiceHealthStatus,
  SystemHealthSnapshot,
  ThresholdStatus,
} from "@/lib/admin-health-roi.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAuthSessionId(claims: unknown): string | null {
  return ((claims as any)?.session_id as string | undefined) ?? null;
}

const StepUpInputSchema = z.object({
  stepUpToken: z.string().max(256).optional(),
});

const GetSystemHealthSchema = StepUpInputSchema.extend({
  runLiveProbes: z.boolean().optional(),
  windowDays: z.number().int().min(1).max(90).optional(),
});

const UpdateHealthThresholdSchema = StepUpInputSchema.extend({
  key: z.string().min(1).max(120),
  warningValue: z.number().finite().min(0).max(1_000_000_000),
  criticalValue: z.number().finite().min(0).max(1_000_000_000),
});

const CreateOperationalAlertSchema = StepUpInputSchema.extend({
  severity: z.enum(["info", "warning", "critical"]),
  source: z.string().min(1).max(120),
  alertKey: z.string().min(1).max(160),
  title: z.string().min(1).max(240),
  detail: z.string().max(2000).nullable().optional(),
});

const TransitionOperationalAlertSchema = StepUpInputSchema.extend({
  id: z.string().uuid(),
  status: z.enum(["acknowledged", "resolved"]),
  resolutionNote: z.string().max(1000).nullable().optional(),
});

/** Fetches System Health Center snapshot (E1 services, E2 scanner, E3 infra, E4 alerts). */
export const getSystemHealthSnapshot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => GetSystemHealthSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { getSystemHealthSnapshotServer } = await import("@/lib/admin-health-roi.server");
    return getSystemHealthSnapshotServer(
      {
        actorUserId: context.userId,
        authSessionId: getAuthSessionId(context.claims),
        stepUpToken: data.stepUpToken,
      },
      {
        runLiveProbes: data.runLiveProbes,
        windowDays: data.windowDays,
      },
    );
  });

/** Updates warning/critical values on `admin_health_thresholds`. */
export const updateHealthThreshold = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => UpdateHealthThresholdSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { updateHealthThresholdServer } = await import("@/lib/admin-health-roi.server");
    return updateHealthThresholdServer(
      {
        actorUserId: context.userId,
        authSessionId: getAuthSessionId(context.claims),
        stepUpToken: data.stepUpToken,
      },
      {
        key: data.key,
        warningValue: data.warningValue,
        criticalValue: data.criticalValue,
      },
    );
  });

/** Creates a deduplicated operational alert in `admin_operational_alerts`. */
export const createOperationalAlert = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateOperationalAlertSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { createOperationalAlertServer } = await import("@/lib/admin-health-roi.server");
    return createOperationalAlertServer(
      {
        actorUserId: context.userId,
        authSessionId: getAuthSessionId(context.claims),
        stepUpToken: data.stepUpToken,
      },
      {
        severity: data.severity,
        source: data.source,
        alertKey: data.alertKey,
        title: data.title,
        detail: data.detail ?? null,
      },
    );
  });

/** Acknowledges or resolves an operational alert in `admin_operational_alerts`. */
export const transitionOperationalAlert = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => TransitionOperationalAlertSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { transitionOperationalAlertServer } = await import("@/lib/admin-health-roi.server");
    return transitionOperationalAlertServer(
      {
        actorUserId: context.userId,
        authSessionId: getAuthSessionId(context.claims),
        stepUpToken: data.stepUpToken,
      },
      {
        id: data.id,
        status: data.status,
        resolutionNote: data.resolutionNote ?? null,
      },
    );
  });

/** Read-only Community ROI Integrity review report (Workstream F). */
export const getCommunityRoiIntegrityReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StepUpInputSchema.parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { getCommunityRoiIntegrityReportServer } = await import("@/lib/admin-health-roi.server");
    return getCommunityRoiIntegrityReportServer({
      actorUserId: context.userId,
      authSessionId: getAuthSessionId(context.claims),
      stepUpToken: data.stepUpToken,
    });
  });
