import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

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
        "id,user_id,market,pair,timeframe,trade_type,scan_mode,scanned_at,created_at,score,gates,gates_passed,invalidation_triggered,invalidation_reason,confidence_pct,trade_bias,risk_reward_ratio,risk_assessment,prop_firm_notes,overall_rationale,flags,entry,sl,tp,pending_order_type,pending_entry,pending_sl,pending_tp,pending_lot_size,management_action,management_new_sl,management_reasoning,management_invalidation,management_next_check,open_position,detected_position,scan_audit",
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

    const sources =
      audit.reminder_sources && typeof audit.reminder_sources === "object"
        ? (audit.reminder_sources as Record<string, any>)
        : {};
    const openPos =
      trade.open_position && typeof trade.open_position === "object"
        ? (trade.open_position as Record<string, any>)
        : null;
    const isMgmt = trade.scan_mode === "management";

    const fallbackResult: Record<string, any> = {
      ...sources,
      mode: isMgmt ? "trade_management" : (sources.mode ?? (trade.trade_type === "Binary" ? "binary" : "entry")),
      score: trade.score,
      gates: trade.gates,
      gates_passed: trade.gates_passed,
      invalidation_triggered: Boolean(trade.invalidation_triggered),
      invalidation_reason: trade.invalidation_reason,
      safety_downgraded: Boolean(audit.safety_downgraded),
      reminder_safety_hold:
        sources.reminder_safety_hold ?? audit.reminder_safety_hold ?? null,
      confidence_pct: trade.confidence_pct,
      trade_bias: trade.trade_bias,
      risk_reward_ratio: trade.risk_reward_ratio,
      risk_assessment: trade.risk_assessment,
      prop_firm_notes: trade.prop_firm_notes,
      overall_rationale: trade.overall_rationale,
      flags: trade.flags,
      entry: trade.entry,
      stop_loss: trade.sl,
      take_profit: trade.tp,
      entry_zone_low: audit.entry_zone_low ?? null,
      entry_zone_high: audit.entry_zone_high ?? null,
      entry_order_type: audit.entry_order_type ?? null,
      tp1: audit.tp1 ?? null,
      tp2: audit.tp2 ?? null,
      pending_order_type: trade.pending_order_type,
      pending_entry: trade.pending_entry,
      pending_stop_loss: trade.pending_sl,
      pending_take_profit: trade.pending_tp,
      pending_lot_size: trade.pending_lot_size,
      recommended_action: trade.management_action,
      new_sl: trade.management_new_sl,
      management_reasoning: trade.management_reasoning,
      invalidation_level: trade.management_invalidation,
      next_check_trigger: sources.next_check_trigger ?? trade.management_next_check,
      open_position: openPos,
      positions: Array.isArray(openPos?.positions) ? openPos.positions : undefined,
    };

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
