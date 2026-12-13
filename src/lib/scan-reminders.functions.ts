import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { buildSavedScanResultFromTradeRow } from "@/lib/scan-lifecycle";

const ActivateReminderInput = z.object({
  trade_id: z.string().uuid(),
  scan_job_id: z.string().uuid().nullable().optional(),
  reminder_type: z.enum(["check_back", "setup_expiry"]),
});

const CancelReminderInput = z.object({
  trade_id: z.string().uuid(),
  scan_job_id: z.string().uuid().nullable().optional(),
  reminder_type: z.enum(["check_back", "setup_expiry"]),
  reason: z.string().max(120).optional(),
});

const GetTradeRemindersInput = z.object({
  trade_id: z.string().uuid(),
  scan_job_id: z.string().uuid().nullable().optional(),
});

export const activateScanReminder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => ActivateReminderInput.parse(data))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { activateScanReminderWithStore, createSupabaseReminderStore } = await import(
      "@/lib/scan-reminders.server"
    );
    return activateScanReminderWithStore(createSupabaseReminderStore(supabaseAdmin), {
      userId: context.userId,
      tradeId: data.trade_id,
      scanJobId: data.scan_job_id ?? null,
      reminderType: data.reminder_type,
    });
  });

export const cancelScanReminder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => CancelReminderInput.parse(data))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { cancelScanReminderWithStore, createSupabaseReminderStore } = await import(
      "@/lib/scan-reminders.server"
    );
    return cancelScanReminderWithStore(createSupabaseReminderStore(supabaseAdmin), {
      userId: context.userId,
      tradeId: data.trade_id,
      scanJobId: data.scan_job_id ?? null,
      reminderType: data.reminder_type,
      reason: data.reason,
    });
  });

export const getScanRemindersForTrade = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => GetTradeRemindersInput.parse(data))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { createSupabaseReminderStore, getScanRemindersForTradeWithStore } = await import(
      "@/lib/scan-reminders.server"
    );
    return getScanRemindersForTradeWithStore(createSupabaseReminderStore(supabaseAdmin), {
      userId: context.userId,
      tradeId: data.trade_id,
      scanJobId: data.scan_job_id,
    });
  });

/**
 * Restores an owned scan result view cleanly across page reloads / deep-links
 * so Check Back & Setup Expiry reminders hydrate directly from the server.
 */
export const getSavedScanForView = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => GetTradeRemindersInput.parse(data))
  .handler(async ({ data, context }) => {
    const { data: trade, error } = await context.supabase
      .from("trades")
      .select(
        "id,user_id,market,pair,timeframe,trade_type,scan_mode,scanned_at,created_at,score,gates,gates_passed,invalidation_triggered,invalidation_reason,confidence_pct,trade_bias,risk_reward_ratio,risk_assessment,prop_firm_notes,overall_rationale,flags,entry,sl,tp,tp1,tp2,tp3,direction,pending_order_type,pending_entry,pending_sl,pending_tp,pending_lot_size,management_action,management_new_sl,management_reasoning,management_invalidation,management_next_check,open_position,detected_position,scan_audit",
      )
      .eq("id", data.trade_id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw error;
    if (!trade) return null;

    const audit = (trade.scan_audit && typeof trade.scan_audit === "object"
      ? trade.scan_audit
      : {}) as Record<string, any>;
    const candidateJobId =
      data.scan_job_id !== undefined
        ? data.scan_job_id
        : typeof audit.scan_job_id === "string"
          ? audit.scan_job_id
          : null;

    let resolvedJobId: string | null = null;
    let jobResult: Record<string, any> | null = null;
    let jobFinishedAt: string | null = null;
    if (candidateJobId) {
      const { data: job } = await context.supabase
        .from("scan_jobs")
        .select("id,user_id,trade_id,status,result,finished_at")
        .eq("id", candidateJobId)
        .eq("user_id", context.userId)
        .maybeSingle();
      if (
        job &&
        (!job.trade_id || job.trade_id === trade.id) &&
        job.status === "done" &&
        job.result &&
        typeof job.result === "object"
      ) {
        resolvedJobId = job.id as string;
        jobResult = job.result as Record<string, any>;
        jobFinishedAt = (job.finished_at as string | null) ?? null;
      }
    }

    const fallbackResult = buildSavedScanResultFromTradeRow(trade);

    return {
      trade_id: trade.id as string,
      scan_job_id: resolvedJobId,
      pair: trade.pair as string,
      timeframe: trade.timeframe as string,
      trade_type: trade.trade_type as string,
      scan_mode: trade.scan_mode as string,
      scanned_at: jobFinishedAt ?? trade.scanned_at ?? trade.created_at,
      result: jobResult ?? fallbackResult,
    };
  });
