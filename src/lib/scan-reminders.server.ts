/**
 * Server-side user-controlled reminder management and safe atomic dispatch
 * helpers for Phase 6B-3 Stage 1.
 *
 * - Reminders are NEVER created automatically on scan completion; users opt in
 *   explicitly per scan and reminder type (`check_back` or `setup_expiry`).
 * - Reminder timestamps are always computed server-side from the stored scan
 *   result using the Phase 6B-1 strict parser (`dynamic-scan-reminders.ts`).
 * - Multiple distinct scans (`scan_job_id`) referencing the same trade can each
 *   hold independent reminders. New scans never cancel older scans' reminders.
 * - Preserves manual `NotifyMeAlert` (`reminder_type = 'manual'`) workflows and
 *   historical records untouched.
 *
 * NOTE: External Web Push acceptance and database state transitions cannot be
 * made mathematically atomic across separate systems. To minimize duplicate
 * pushes and notifications on partial failures, dispatch claims rows with a
 * lease fence (`status = 'processing' AND processing_at = lease`), records
 * confirmed push delivery (`push_sent_at` + `status = 'sent'`) before
 * inserting the idempotent in-app notification (`scan_alert_id`), and uses
 * bounded exponential backoff retries for transient failures.
 */
import {
  evaluateCheckBackEligibility,
  evaluateSetupExpiryEligibility,
  formatReminderLocalTime,
  parseDynamicScanReminders,
  resolveAuthoritativeSetupExpiry,
  type DynamicReminderKind,
  type ParsedScanReminder,
} from "@/lib/dynamic-scan-reminders";
import { hasResultValue } from "@/lib/result-display";
import { sendPushToUser } from "@/lib/push.server";

export type ReminderType = "manual" | DynamicReminderKind;
export type ReminderStatus = "pending" | "processing" | "sent" | "cancelled" | "failed";

export const REMINDER_LEASE_MS = 5 * 60_000;
export const FAILED_RETRY_COOLDOWN_MS = 60_000;
export const MAX_REMINDER_RETRIES = 3;
export const RETRY_BACKOFF_MS = [60_000, 300_000, 900_000] as const;
export const FAILED_MAX_AGE_MS = 6 * 60 * 60_000;

const TERMINAL_TRADE_STATUSES = new Set([
  "WIN",
  "LOSS",
  "BE",
  "VOID",
  "CANCELLED",
  "CLOSED",
  "EXPIRED",
]);

export type ScanAlertRow = {
  id: string;
  user_id: string;
  trade_id: string | null;
  scan_job_id: string | null;
  pair: string;
  timeframe: string | null;
  zone_label: string;
  note: string | null;
  remind_at: string;
  notified_at: string | null;
  dismissed: boolean;
  reminder_type: ReminderType;
  status: ReminderStatus;
  processing_at: string | null;
  retry_count?: number;
  next_retry_at?: string | null;
  last_error?: string | null;
  push_sent_at?: string | null;
  cancelled_reason?: string | null;
  updated_at: string;
};

export type TradeStateRow = {
  id: string;
  status: string;
  settled_at: string | null;
  invalidation_triggered: boolean | null;
  triggered_at: string | null;
  invalidation_reason?: string | null;
  scan_audit?: Record<string, any> | null;
};

export type StoredTradeRecord = TradeStateRow & {
  user_id: string;
  pair: string;
  timeframe: string | null;
  scanned_at: string | null;
  created_at: string | null;
  scan_mode: string | null;
  trade_bias: string | null;
  pending_order_type: string | null;
  entry?: number | null;
  pending_entry?: number | null;
  pending_sl?: number | null;
  pending_tp?: number | null;
  invalidation_reason?: string | null;
  management_next_check: string | null;
  scan_audit: Record<string, any> | null;
};

export type StoredScanJobRecord = {
  id: string;
  user_id: string;
  trade_id: string | null;
  status: string;
  result: Record<string, any> | null;
  finished_at: string | null;
  created_at: string | null;
};

export type ActivateReminderErrorCode =
  | "not_found"
  | "forbidden"
  | "scan_job_not_found"
  | "scan_mismatch"
  | "scan_incomplete"
  | "trade_closed"
  | "setup_invalidated"
  | "already_triggered"
  | "not_actionable"
  | "no_explicit_time"
  | "already_expired"
  | "already_sent";

export type ActivateReminderResult =
  | {
      ok: true;
      created: boolean;
      alreadyActive: boolean;
      reminder: ScanAlertRow;
    }
  | {
      ok: false;
      code: ActivateReminderErrorCode;
      reason: string;
    };

export type CancelReminderResult =
  | {
      ok: true;
      cancelledCount: number;
    }
  | {
      ok: false;
      code: "not_found" | "forbidden";
      reason: string;
    };

export type GetTradeRemindersResult =
  | {
      ok: true;
      reminders: ScanAlertRow[];
    }
  | {
      ok: false;
      code: "not_found" | "forbidden";
      reason: string;
    };

export type ReminderStore = {
  loadTradeById: (tradeId: string) => Promise<StoredTradeRecord | null>;
  loadScanJobById: (jobId: string) => Promise<StoredScanJobRecord | null>;
  loadUserTimeZone: (userId: string) => Promise<string | null>;
  findActiveForScan: (args: {
    userId: string;
    tradeId: string;
    scanJobId: string | null;
    reminderType: DynamicReminderKind;
  }) => Promise<ScanAlertRow | null>;
  findSentForScan: (args: {
    userId: string;
    tradeId: string;
    scanJobId: string | null;
    reminderType: DynamicReminderKind;
  }) => Promise<ScanAlertRow | null>;
  listRemindersForTrade: (args: {
    userId: string;
    tradeId: string;
    scanJobId?: string | null;
  }) => Promise<ScanAlertRow[]>;
  insertOptInReminder: (row: {
    user_id: string;
    trade_id: string;
    scan_job_id: string | null;
    pair: string;
    timeframe: string | null;
    zone_label: string;
    note: string;
    remind_at: string;
    reminder_type: DynamicReminderKind;
    status: "pending";
  }) => Promise<{ created: boolean; row: ScanAlertRow | null }>;
  cancelForScan: (args: {
    userId: string;
    tradeId: string;
    scanJobId: string | null;
    reminderType: DynamicReminderKind;
    cancelledReason: string;
    nowIso: string;
  }) => Promise<number>;
  cancelForTrade: (args: {
    tradeId: string;
    userId?: string | null;
    types: DynamicReminderKind[];
    cancelledReason?: string;
    nowIso: string;
  }) => Promise<number>;
  listDueCandidates: (args: {
    nowIso: string;
    staleLeaseIso: string;
    retryBeforeIso: string;
    minRemindAtIso: string;
    limit: number;
  }) => Promise<ScanAlertRow[]>;
  claimCandidate: (args: {
    id: string;
    expectedStatus: "pending" | "processing" | "failed";
    expectedProcessingAt?: string | null;
    expectedUpdatedAt?: string | null;
    claimIso: string;
  }) => Promise<ScanAlertRow | null>;
  loadTradeStates: (tradeIds: string[]) => Promise<Record<string, TradeStateRow>>;
  markCancelled: (args: {
    id: string;
    expectedProcessingAt: string;
    nowIso: string;
    cancelledReason?: string;
  }) => Promise<boolean>;
  markSent: (args: {
    id: string;
    expectedProcessingAt: string;
    nowIso: string;
    pushSentAt?: string | null;
  }) => Promise<boolean>;
  markFailed: (args: {
    id: string;
    expectedProcessingAt: string;
    nowIso: string;
    retryCount: number;
    nextRetryAt: string | null;
    lastError: string;
    permanent?: boolean;
    notifiedAt?: string | null;
  }) => Promise<boolean>;
  loadUserAutoScanReminders?: (userIds: string[]) => Promise<Record<string, boolean>>;
  insertNotification: (row: {
    user_id: string;
    type: string;
    trade_id: string | null;
    scan_alert_id: string;
    title: string;
    body: string;
    url: string;
  }) => Promise<void>;
  sendPush: (
    userId: string,
    payload: {
      title: string;
      body: string;
      url?: string;
      tag?: string;
      requireInteraction?: boolean;
    },
  ) => Promise<{
    sent: number;
    failed: number;
    permanentFailed?: number;
    transientFailed?: number;
  }>;
};

/**
 * Extracts only the raw timing/eligibility fields from an AI scan result for
 * compact persistence inside `trades.scan_audit.reminder_sources`, enabling
 * strict server-side parsing even for synchronous scans without a `scan_jobs` row.
 */
export function buildReminderSourceSnapshot(
  parsed: Record<string, any>,
  scanMode: "entry" | "trade_management" | "binary" | string,
): Record<string, any> {
  const scheduleFirst =
    Array.isArray(parsed.alerts?.next_check_schedule) && parsed.alerts.next_check_schedule.length > 0
      ? [parsed.alerts.next_check_schedule[0]]
      : null;

  return {
    scan_mode: scanMode,
    mode: parsed.mode ?? null,
    detected_timeframe: parsed.detected_timeframe ?? null,
    trade_bias: parsed.trade_bias ?? null,
    binary_direction: parsed.binary_direction ?? null,
    binary_expiry: parsed.binary_expiry ?? null,
    pending_order_type: parsed.pending_order_type ?? null,
    pending_entry: parsed.pending_entry ?? null,
    pending_stop_loss: parsed.pending_stop_loss ?? null,
    pending_take_profit: parsed.pending_take_profit ?? null,
    pending_note: parsed.pending_note ?? null,
    pending_order: parsed.pending_order
      ? {
          trigger_condition: parsed.pending_order.trigger_condition ?? null,
          pending_note: parsed.pending_order.pending_note ?? null,
          note: parsed.pending_order.note ?? null,
        }
      : null,
    next_scan_suggestion: parsed.next_scan_suggestion ?? null,
    next_check_trigger: parsed.next_check_trigger ?? null,
    alerts: parsed.alerts
      ? {
          next_check: parsed.alerts.next_check ?? null,
          next_check_trigger: parsed.alerts.next_check_trigger ?? null,
          next_check_schedule: scheduleFirst,
        }
      : null,
    execution: parsed.execution
      ? {
          expiry_suggestion: parsed.execution.expiry_suggestion ?? null,
        }
      : null,
    invalidation_triggered: Boolean(parsed.invalidation_triggered),
    invalidation_reason: parsed.invalidation_reason ?? null,
    hard_block_triggered: Boolean(parsed.hard_block_triggered),
    hard_block_reason: (parsed as any).hard_block_reason ?? null,
    reminder_safety_hold: (parsed as any).reminder_safety_hold ?? null,
    execution_authorization: (parsed as any).execution_authorization ?? null,
    request_context: (parsed as any).request_context ?? null,
    open_position_detected: Boolean((parsed as any).open_position_detected),
    detected_position: (parsed as any).detected_position ?? null,
    detected_positions: (parsed as any).detected_positions ?? null,
    chart_detection_status: (parsed as any).chart_detection_status ?? null,
    market_opportunity: (parsed as any).market_opportunity ?? null,
    execution_authorized:
      typeof (parsed as any).execution_authorized === "boolean"
        ? (parsed as any).execution_authorized
        : null,
    execution_status: (parsed as any).execution_status ?? null,
    additional_entry_context: (parsed as any).additional_entry_context ?? null,
    suggested_lot_size: (parsed as any).suggested_lot_size ?? null,
    suggested_lot_below_min: Boolean((parsed as any).suggested_lot_below_min),
    lot_sizing_note: (parsed as any).lot_sizing_note ?? null,
    lot_sizing_mode: (parsed as any).lot_sizing_mode ?? null,
    risk_breakdown: (parsed as any).risk_breakdown ?? null,
    risk_profile_applied: (parsed as any).risk_profile_applied ?? null,
    risk_profile_note: (parsed as any).risk_profile_note ?? null,
    account_automation: (parsed as any).account_automation ?? null,
  };
}

function scopeScanQuery(
  query: any,
  args: { userId: string; tradeId: string; scanJobId: string | null },
) {
  let q = query.eq("user_id", args.userId);
  if (args.scanJobId) {
    return q.eq("scan_job_id", args.scanJobId);
  }
  return q.eq("trade_id", args.tradeId).is("scan_job_id", null);
}

export function createSupabaseReminderStore(client: any): ReminderStore {
  return {
    async loadTradeById(tradeId) {
      const { data, error } = await client
        .from("trades")
        .select(
          "id, user_id, pair, timeframe, status, settled_at, invalidation_triggered, invalidation_reason, triggered_at, scanned_at, created_at, scan_mode, trade_bias, entry, pending_order_type, pending_entry, pending_sl, pending_tp, management_next_check, scan_audit",
        )
        .eq("id", tradeId)
        .maybeSingle();
      if (error) throw error;
      return (data as StoredTradeRecord | null) ?? null;
    },

    async loadScanJobById(jobId) {
      const { data, error } = await client
        .from("scan_jobs")
        .select("id, user_id, trade_id, status, result, finished_at, created_at")
        .eq("id", jobId)
        .maybeSingle();
      if (error) throw error;
      return (data as StoredScanJobRecord | null) ?? null;
    },

    async loadUserTimeZone(userId) {
      const { data, error } = await client
        .from("profiles")
        .select("timezone")
        .eq("id", userId)
        .maybeSingle();
      if (error) throw error;
      return typeof data?.timezone === "string" ? data.timezone : null;
    },

    async findActiveForScan({ userId, tradeId, scanJobId, reminderType }) {
      const q = scopeScanQuery(
        client
          .from("scan_alerts")
          .select("*")
          .eq("reminder_type", reminderType)
          .eq("dismissed", false)
          .is("notified_at", null)
          .in("status", ["pending", "processing", "failed"])
          .limit(1),
        { userId, tradeId, scanJobId },
      );
      const { data, error } = await q.maybeSingle();
      if (error) throw error;
      return (data as ScanAlertRow | null) ?? null;
    },

    async findSentForScan({ userId, tradeId, scanJobId, reminderType }) {
      const q = scopeScanQuery(
        client
          .from("scan_alerts")
          .select("*")
          .eq("reminder_type", reminderType)
          .eq("status", "sent")
          .order("updated_at", { ascending: false })
          .limit(1),
        { userId, tradeId, scanJobId },
      );
      const { data, error } = await q.maybeSingle();
      if (error) throw error;
      return (data as ScanAlertRow | null) ?? null;
    },

    async listRemindersForTrade({ userId, tradeId, scanJobId }) {
      let q = client
        .from("scan_alerts")
        .select("*")
        .eq("user_id", userId)
        .eq("trade_id", tradeId)
        .in("reminder_type", ["check_back", "setup_expiry"])
        .order("created_at", { ascending: false });
      if (scanJobId !== undefined) {
        q = scanJobId ? q.eq("scan_job_id", scanJobId) : q.is("scan_job_id", null);
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as ScanAlertRow[];
    },

    async insertOptInReminder(row) {
      const { data, error } = await client
        .from("scan_alerts")
        .insert(row)
        .select("*")
        .single();
      if (error) {
        if (error.code === "23505" || /duplicate key/i.test(String(error.message ?? ""))) {
          return { created: false, row: null };
        }
        throw error;
      }
      return { created: true, row: data as ScanAlertRow };
    },

    async cancelForScan({ userId, tradeId, scanJobId, reminderType, cancelledReason, nowIso }) {
      const q = scopeScanQuery(
        client
          .from("scan_alerts")
          .update({
            status: "cancelled",
            dismissed: true,
            processing_at: null,
            next_retry_at: null,
            cancelled_reason: cancelledReason,
            updated_at: nowIso,
          })
          .eq("reminder_type", reminderType)
          .eq("dismissed", false)
          .is("notified_at", null)
          .in("status", ["pending", "processing", "failed"]),
        { userId, tradeId, scanJobId },
      );
      const { data, error } = await q.select("id");
      if (error) throw error;
      return Array.isArray(data) ? data.length : 0;
    },

    async cancelForTrade({ tradeId, userId, types, cancelledReason, nowIso }) {
      let q = client
        .from("scan_alerts")
        .update({
          status: "cancelled",
          dismissed: true,
          processing_at: null,
          next_retry_at: null,
          cancelled_reason: cancelledReason ?? "trade_closed",
          updated_at: nowIso,
        })
        .eq("trade_id", tradeId)
        .in("reminder_type", types)
        .eq("dismissed", false)
        .is("notified_at", null)
        .in("status", ["pending", "processing", "failed"]);
      if (userId) q = q.eq("user_id", userId);
      const { data, error } = await q.select("id");
      if (error) throw error;
      return Array.isArray(data) ? data.length : 0;
    },

    async listDueCandidates({ nowIso, staleLeaseIso, retryBeforeIso, limit }) {
      const { data, error } = await client
        .from("scan_alerts")
        .select("*")
        .eq("dismissed", false)
        .is("notified_at", null)
        .lte("remind_at", nowIso)
        .or(
          [
            "status.eq.pending",
            `and(status.eq.processing,processing_at.lte.${staleLeaseIso})`,
            `and(status.eq.failed,retry_count.lt.${MAX_REMINDER_RETRIES},next_retry_at.lte.${nowIso})`,
            `and(status.eq.failed,retry_count.lt.${MAX_REMINDER_RETRIES},next_retry_at.is.null,updated_at.lte.${retryBeforeIso})`,
          ].join(","),
        )
        .order("remind_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as ScanAlertRow[];
    },

    async claimCandidate({ id, expectedStatus, expectedProcessingAt, expectedUpdatedAt, claimIso }) {
      let q = client
        .from("scan_alerts")
        .update({
          status: "processing",
          processing_at: claimIso,
          updated_at: claimIso,
        })
        .eq("id", id)
        .eq("status", expectedStatus)
        .eq("dismissed", false)
        .is("notified_at", null);

      if (expectedStatus === "processing" && expectedProcessingAt) {
        q = q.eq("processing_at", expectedProcessingAt);
      } else if (expectedStatus === "failed" && expectedUpdatedAt) {
        q = q.eq("updated_at", expectedUpdatedAt);
      }

      const { data, error } = await q.select("*").maybeSingle();
      if (error) throw error;
      return (data as ScanAlertRow | null) ?? null;
    },

    async loadTradeStates(tradeIds) {
      if (!tradeIds.length) return {};
      const { data, error } = await client
        .from("trades")
        .select("id, status, settled_at, invalidation_triggered, invalidation_reason, triggered_at, scan_audit")
        .in("id", tradeIds);
      if (error) throw error;
      const map: Record<string, TradeStateRow> = {};
      for (const t of (data ?? []) as TradeStateRow[]) {
        map[t.id] = t;
      }
      return map;
    },

    async markCancelled({ id, expectedProcessingAt, nowIso, cancelledReason }) {
      const { data, error } = await client
        .from("scan_alerts")
        .update({
          status: "cancelled",
          dismissed: true,
          processing_at: null,
          next_retry_at: null,
          cancelled_reason: cancelledReason ?? "trade_terminal_or_invalidated",
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "processing")
        .eq("processing_at", expectedProcessingAt)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return Boolean(data?.id);
    },

    async markSent({ id, expectedProcessingAt, nowIso, pushSentAt }) {
      const patch: Record<string, any> = {
        status: "sent",
        notified_at: nowIso,
        processing_at: null,
        next_retry_at: null,
        last_error: null,
        updated_at: nowIso,
      };
      if (pushSentAt !== undefined) {
        patch.push_sent_at = pushSentAt;
      }
      const { data, error } = await client
        .from("scan_alerts")
        .update(patch)
        .eq("id", id)
        .eq("status", "processing")
        .eq("processing_at", expectedProcessingAt)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return Boolean(data?.id);
    },

    async markFailed({
      id,
      expectedProcessingAt,
      nowIso,
      retryCount,
      nextRetryAt,
      lastError,
      permanent,
      notifiedAt,
    }) {
      const patch: Record<string, any> = {
        status: "failed",
        dismissed: permanent === true,
        retry_count: retryCount,
        next_retry_at: permanent === true ? null : nextRetryAt,
        last_error: lastError,
        processing_at: null,
        updated_at: nowIso,
      };
      if (notifiedAt !== undefined) {
        patch.notified_at = notifiedAt;
      }
      const { data, error } = await client
        .from("scan_alerts")
        .update(patch)
        .eq("id", id)
        .eq("status", "processing")
        .eq("processing_at", expectedProcessingAt)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return Boolean(data?.id);
    },

    async loadUserAutoScanReminders(userIds) {
      if (!userIds.length) return {};
      const { data, error } = await client
        .from("profiles")
        .select("id, auto_scan_reminders")
        .in("id", userIds);
      if (error) throw error;
      const map: Record<string, boolean> = {};
      for (const p of (data ?? []) as { id: string; auto_scan_reminders?: boolean | null }[]) {
        map[p.id] = p.auto_scan_reminders !== false;
      }
      return map;
    },

    async insertNotification(row) {
      const { error } = await client.from("notifications").insert(row);
      if (error) {
        // uq_notifications_scan_alert_id prevents duplicate inbox items across retries.
        if (error.code === "23505" || /duplicate key/i.test(String(error.message ?? ""))) {
          return;
        }
        throw error;
      }
    },

    sendPush: sendPushToUser,
  };
}

function isTradeTerminalOrInvalidated(
  trade: TradeStateRow | undefined,
  reminderType: ReminderType,
): { closed: boolean; reason?: string } {
  if (!trade) return { closed: false };
  if (trade.settled_at != null) return { closed: true, reason: "trade_settled" };
  if (TERMINAL_TRADE_STATUSES.has(String(trade.status ?? "").trim().toUpperCase())) {
    return { closed: true, reason: "trade_closed" };
  }
  if (trade.invalidation_triggered === true) {
    const checkBackHold = evaluateCheckBackEligibility({
      result: trade.scan_audit?.reminder_sources ?? {
        reminder_safety_hold: trade.scan_audit?.reminder_safety_hold ?? null,
        invalidation_triggered: trade.invalidation_triggered,
        invalidation_reason: trade.invalidation_reason,
      },
      tradeInvalidated: trade.invalidation_triggered,
      tradeInvalidationReason: trade.invalidation_reason,
    });
    if (!(reminderType === "check_back" && checkBackHold.eligible)) {
      return { closed: true, reason: "setup_invalidated" };
    }
  }
  if (reminderType === "setup_expiry" && trade.triggered_at != null) {
    return { closed: true, reason: "pending_triggered" };
  }
  return { closed: false };
}

function buildReminderNote(
  kind: DynamicReminderKind,
  parsedReminder: ParsedScanReminder,
  pair: string,
  parsed: Record<string, any>,
): { zoneLabel: string; note: string } {
  const localClock = formatReminderLocalTime(parsedReminder.remindAt, parsedReminder.timeZone);
  const whenSuffix = localClock ? ` (${localClock})` : "";
  if (kind === "check_back") {
    const scheduleAction =
      Array.isArray(parsed.alerts?.next_check_schedule) &&
      typeof parsed.alerts.next_check_schedule[0]?.action === "string"
        ? parsed.alerts.next_check_schedule[0].action.trim()
        : null;
    return {
      zoneLabel: "Check Back",
      note: scheduleAction || `Time to re-check ${pair}${whenSuffix} — run a fresh scan.`,
    };
  }

  const expiryCheck = evaluateSetupExpiryEligibility({ result: parsed });
  const pendingType =
    expiryCheck.eligible && expiryCheck.kind === "pending" && hasResultValue(parsed.pending_order_type)
      ? String(parsed.pending_order_type).trim()
      : null;
  return {
    zoneLabel: pendingType ? `${pendingType} expiry` : "Setup Expiry",
    note: pendingType
      ? `${pendingType} setup validity ends${whenSuffix} — cancel if unfilled and scan again.`
      : `${pair} setup validity ends${whenSuffix} — review or re-scan.`,
  };
}

function reconstructStoredScanResult(
  trade: StoredTradeRecord,
  job: StoredScanJobRecord | null,
): Record<string, any> | null {
  if (job?.result && typeof job.result === "object") {
    return job.result;
  }
  const sources = trade.scan_audit?.reminder_sources;
  if (sources && typeof sources === "object") {
    return {
      ...sources,
      invalidation_triggered: Boolean(trade.invalidation_triggered || sources.invalidation_triggered),
      invalidation_reason: sources.invalidation_reason ?? trade.invalidation_reason ?? null,
      reminder_safety_hold:
        sources.reminder_safety_hold ?? trade.scan_audit?.reminder_safety_hold ?? null,
      pending_entry: sources.pending_entry ?? trade.pending_entry,
      pending_stop_loss: sources.pending_stop_loss ?? trade.pending_sl,
      pending_take_profit: sources.pending_take_profit ?? trade.pending_tp,
      next_check_trigger: sources.next_check_trigger ?? trade.management_next_check ?? null,
    };
  }
  // Fallback for minimal trade records without embedded reminder_sources.
  return {
    mode: trade.scan_mode === "management" ? "trade_management" : trade.scan_mode ?? "entry",
    trade_bias: trade.trade_bias,
    pending_order_type: trade.pending_order_type,
    pending_entry: trade.pending_entry,
    pending_stop_loss: trade.pending_sl,
    pending_take_profit: trade.pending_tp,
    next_check_trigger: trade.management_next_check,
    invalidation_triggered: Boolean(trade.invalidation_triggered),
    invalidation_reason: trade.invalidation_reason ?? null,
  };
}

/**
 * Explicitly activates a user-controlled `check_back` or `setup_expiry`
 * reminder for a specific scan (`scan_job_id` or synchronous `trade_id`).
 * Always derives `remind_at` server-side from the stored scan result.
 */
export async function activateScanReminderWithStore(
  store: ReminderStore,
  input: {
    userId: string;
    tradeId: string;
    scanJobId?: string | null;
    reminderType: DynamicReminderKind;
  },
  now = new Date(),
): Promise<ActivateReminderResult> {
  const trade = await store.loadTradeById(input.tradeId);
  if (!trade) {
    return { ok: false, code: "not_found", reason: "Scan record not found." };
  }
  if (trade.user_id !== input.userId) {
    return { ok: false, code: "forbidden", reason: "You can only manage reminders on your own scans." };
  }

  let job: StoredScanJobRecord | null = null;
  let effectiveJobForResult: StoredScanJobRecord | null = null;
  const effectiveScanJobId = input.scanJobId ?? null;
  if (effectiveScanJobId) {
    job = await store.loadScanJobById(effectiveScanJobId);
    if (!job) {
      return { ok: false, code: "scan_job_not_found", reason: "Stored scan job not found." };
    }
    if (job.user_id !== input.userId) {
      return { ok: false, code: "forbidden", reason: "You can only manage reminders on your own scans." };
    }
    if (job.trade_id && job.trade_id !== trade.id) {
      return { ok: false, code: "scan_mismatch", reason: "Scan job does not belong to this trade." };
    }
    if (job.status === "done" && job.result && typeof job.result === "object") {
      effectiveJobForResult = job;
    } else {
      const auditJobId =
        trade.scan_audit && typeof trade.scan_audit === "object"
          ? (trade.scan_audit as Record<string, any>).scan_job_id
          : null;
      const reminderSources =
        trade.scan_audit && typeof trade.scan_audit === "object"
          ? (trade.scan_audit as Record<string, any>).reminder_sources
          : null;
      const jobMatchesTrade = auditJobId === effectiveScanJobId || job.trade_id === trade.id;
      const tradeHasCompletedAnalysis =
        Boolean(trade.scanned_at) &&
        Boolean(reminderSources && typeof reminderSources === "object");
      if (!jobMatchesTrade || !tradeHasCompletedAnalysis) {
        return { ok: false, code: "scan_incomplete", reason: "Scan analysis is not completed yet." };
      }
    }
  }

  if (
    trade.settled_at != null ||
    TERMINAL_TRADE_STATUSES.has(String(trade.status ?? "").trim().toUpperCase())
  ) {
    return { ok: false, code: "trade_closed", reason: "This trade is already settled or closed." };
  }

  const storedResult = reconstructStoredScanResult(trade, effectiveJobForResult);
  const safetyDowngraded =
    trade.scan_audit && typeof trade.scan_audit === "object"
      ? Boolean((trade.scan_audit as Record<string, any>).safety_downgraded)
      : false;

  const scannedAt = effectiveJobForResult?.finished_at ?? trade.scanned_at ?? trade.created_at;
  if (!scannedAt) {
    return { ok: false, code: "no_explicit_time", reason: "Scan completion timestamp missing." };
  }
  const userTimeZone = await store.loadUserTimeZone(input.userId);

  let parsedReminder: ParsedScanReminder | null = null;
  if (input.reminderType === "setup_expiry") {
    const expiryEligibility = evaluateSetupExpiryEligibility({
      result: storedResult,
      tradeScanMode: trade.scan_mode,
      tradeTriggeredAt: trade.triggered_at,
      tradeInvalidated: trade.invalidation_triggered,
      tradeInvalidationReason: trade.invalidation_reason,
      tradePendingOrderType: trade.pending_order_type,
      tradeBias: trade.trade_bias,
      tradeEntry: trade.entry,
      tradePendingEntry: trade.pending_entry,
      tradePendingSl: trade.pending_sl,
      tradePendingTp: trade.pending_tp,
      safetyDowngraded,
    });
    if (!expiryEligibility.eligible) {
      return {
        ok: false,
        code: expiryEligibility.code,
        reason: expiryEligibility.reason,
      };
    }

    const authoritativeTf =
      (typeof storedResult?.detected_timeframe === "string" && storedResult.detected_timeframe.trim()
        ? storedResult.detected_timeframe.trim()
        : null) ?? trade.timeframe;
    parsedReminder = resolveAuthoritativeSetupExpiry({
      isBinary: expiryEligibility.kind === "binary",
      scannedAt,
      timeframe: authoritativeTf,
      orderType: expiryEligibility.pendingOrderType,
      userTimeZone,
    });
  } else {
    const checkBackEligibility = evaluateCheckBackEligibility({
      result: storedResult,
      tradeInvalidated: trade.invalidation_triggered,
      tradeInvalidationReason: trade.invalidation_reason,
      safetyDowngraded,
    });
    if (!checkBackEligibility.eligible) {
      return {
        ok: false,
        code: checkBackEligibility.code,
        reason: checkBackEligibility.reason,
      };
    }

    const extracted = parseDynamicScanReminders(storedResult, {
      scannedAt,
      userTimeZone,
    });
    parsedReminder = extracted.check_back;
  }

  if (!parsedReminder) {
    return {
      ok: false,
      code: "no_explicit_time",
      reason: "This scan did not specify a concrete deadline for that reminder.",
    };
  }

  if (parsedReminder.remindAt.getTime() <= now.getTime()) {
    return {
      ok: false,
      code: "already_expired",
      reason: "The reminder deadline from this scan has already passed.",
    };
  }

  const alreadySent = await store.findSentForScan({
    userId: input.userId,
    tradeId: trade.id,
    scanJobId: effectiveScanJobId,
    reminderType: input.reminderType,
  });
  if (alreadySent) {
    return {
      ok: false,
      code: "already_sent",
      reason: "This reminder has already been delivered for this scan.",
    };
  }

  const existingActive = await store.findActiveForScan({
    userId: input.userId,
    tradeId: trade.id,
    scanJobId: effectiveScanJobId,
    reminderType: input.reminderType,
  });
  if (existingActive) {
    return {
      ok: true,
      created: false,
      alreadyActive: true,
      reminder: existingActive,
    };
  }

  const safeStoredResult = storedResult ?? {};
  const tfRaw = safeStoredResult.detected_timeframe ?? trade.timeframe ?? null;
  const timeframe = typeof tfRaw === "string" && tfRaw.trim() ? tfRaw.trim() : null;
  const { zoneLabel, note } = buildReminderNote(
    input.reminderType,
    parsedReminder,
    trade.pair,
    safeStoredResult,
  );

  const inserted = await store.insertOptInReminder({
    user_id: input.userId,
    trade_id: trade.id,
    scan_job_id: effectiveScanJobId,
    pair: trade.pair,
    timeframe,
    zone_label: zoneLabel,
    note,
    remind_at: parsedReminder.remindAtIso,
    reminder_type: input.reminderType,
    status: "pending",
  });

  if (inserted.created && inserted.row) {
    return {
      ok: true,
      created: true,
      alreadyActive: false,
      reminder: inserted.row,
    };
  }

  const raced = await store.findActiveForScan({
    userId: input.userId,
    tradeId: trade.id,
    scanJobId: effectiveScanJobId,
    reminderType: input.reminderType,
  });
  if (raced) {
    return {
      ok: true,
      created: false,
      alreadyActive: true,
      reminder: raced,
    };
  }

  throw new Error("failed_to_activate_reminder");
}

/**
 * Cancels only the selected scan and reminder type (`check_back` or `setup_expiry`).
 * Never cancels other reminder types, other scans on the same trade, or manual alerts.
 */
export async function cancelScanReminderWithStore(
  store: ReminderStore,
  input: {
    userId: string;
    tradeId: string;
    scanJobId?: string | null;
    reminderType: DynamicReminderKind;
    reason?: string;
  },
  now = new Date(),
): Promise<CancelReminderResult> {
  const trade = await store.loadTradeById(input.tradeId);
  if (!trade) {
    return { ok: false, code: "not_found", reason: "Scan record not found." };
  }
  if (trade.user_id !== input.userId) {
    return { ok: false, code: "forbidden", reason: "You can only cancel reminders on your own scans." };
  }

  const cancelledCount = await store.cancelForScan({
    userId: input.userId,
    tradeId: trade.id,
    scanJobId: input.scanJobId ?? null,
    reminderType: input.reminderType,
    cancelledReason: input.reason?.trim() || "user_cancelled",
    nowIso: now.toISOString(),
  });

  return { ok: true, cancelledCount };
}

/** Lists user-controlled scan reminders for an owned trade (optionally narrowed by `scan_job_id`). */
export async function getScanRemindersForTradeWithStore(
  store: ReminderStore,
  input: {
    userId: string;
    tradeId: string;
    scanJobId?: string | null;
  },
): Promise<GetTradeRemindersResult> {
  const trade = await store.loadTradeById(input.tradeId);
  if (!trade) {
    return { ok: false, code: "not_found", reason: "Scan record not found." };
  }
  if (trade.user_id !== input.userId) {
    return { ok: false, code: "forbidden", reason: "You can only view reminders for your own scans." };
  }

  const reminders = await store.listRemindersForTrade({
    userId: input.userId,
    tradeId: trade.id,
    scanJobId: input.scanJobId,
  });
  return { ok: true, reminders };
}

/**
 * Cancels active opt-in reminders for a settled or triggered trade without
 * affecting manual watches or unrelated scans.
 */
export async function cancelAutomaticRemindersForTrade(args: {
  tradeId: string;
  userId?: string | null;
  types?: DynamicReminderKind[];
  cancelledReason?: string;
}) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const store = createSupabaseReminderStore(supabaseAdmin);
  return store.cancelForTrade({
    tradeId: args.tradeId,
    userId: args.userId ?? null,
    types: args.types ?? ["check_back", "setup_expiry"],
    cancelledReason: args.cancelledReason ?? "trade_lifecycle_updated",
    nowIso: new Date().toISOString(),
  });
}

function notificationCopy(alert: ScanAlertRow): {
  type: string;
  title: string;
  body: string;
  tag: string;
  requireInteraction: boolean;
} {
  if (alert.reminder_type === "check_back") {
    return {
      type: "scan_check_back",
      title: `${alert.pair} · Check Back`,
      body:
        alert.note ||
        `${alert.pair}${alert.timeframe ? ` (${alert.timeframe})` : ""} is due for re-evaluation — run a fresh scan.`,
      tag: `scan-reminder-${alert.id}`,
      requireInteraction: true,
    };
  }
  if (alert.reminder_type === "setup_expiry") {
    return {
      type: "scan_setup_expiry",
      title: `${alert.pair} · Setup Expiry`,
      body:
        alert.note ||
        `${alert.zone_label}${alert.timeframe ? ` (${alert.timeframe})` : ""} validity window has ended.`,
      tag: `scan-reminder-${alert.id}`,
      requireInteraction: true,
    };
  }
  // Preserve existing manual NotifyMeAlert wording and tag format verbatim.
  return {
    type: "watch_ready",
    title: `${alert.pair} · zone ready`,
    body: `${alert.zone_label}${alert.timeframe ? ` (${alert.timeframe})` : ""} — run a fresh scan to check if it's still valid.`,
    tag: `watch-${alert.id}`,
    requireInteraction: true,
  };
}

function computeNextRetryIso(nextRetryCount: number, nowMs: number): string {
  const idx = Math.max(0, Math.min(RETRY_BACKOFF_MS.length - 1, nextRetryCount - 1));
  return new Date(nowMs + RETRY_BACKOFF_MS[idx]).toISOString();
}

/**
 * Atomically claims due alerts with lease fencing, enforces bounded backoff
 * retries, records push delivery confirmation before inserting an idempotent
 * in-app notification, and preserves manual-alert dispatch semantics.
 */
export async function dispatchDueScanAlertsWithStore(
  store: ReminderStore,
  opts?: { limit?: number; now?: Date },
): Promise<{
  claimed: number;
  delivered: number;
  sentRows: number;
  cancelledRows: number;
  failedRows: number;
}> {
  const now = opts?.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const candidates = await store.listDueCandidates({
    nowIso,
    staleLeaseIso: new Date(nowMs - REMINDER_LEASE_MS).toISOString(),
    retryBeforeIso: new Date(nowMs - FAILED_RETRY_COOLDOWN_MS).toISOString(),
    minRemindAtIso: new Date(nowMs - FAILED_MAX_AGE_MS).toISOString(),
    limit: opts?.limit ?? 200,
  });

  if (!candidates.length) {
    return { claimed: 0, delivered: 0, sentRows: 0, cancelledRows: 0, failedRows: 0 };
  }

  const claimedRows: ScanAlertRow[] = [];
  for (const row of candidates) {
    if (
      row.status === "failed" &&
      row.reminder_type !== "manual" &&
      Date.parse(row.remind_at) < nowMs - FAILED_MAX_AGE_MS
    ) {
      continue;
    }
    const claimed = await store.claimCandidate({
      id: row.id,
      expectedStatus: row.status as "pending" | "processing" | "failed",
      expectedProcessingAt: row.processing_at,
      expectedUpdatedAt: row.updated_at,
      claimIso: nowIso,
    });
    if (claimed) claimedRows.push(claimed);
  }

  const autoTradeIds = Array.from(
    new Set(
      claimedRows
        .filter((r) => r.reminder_type !== "manual" && r.trade_id)
        .map((r) => r.trade_id as string),
    ),
  );
  const tradesById = await store.loadTradeStates(autoTradeIds);
  const autoUserIds = Array.from(
    new Set(
      claimedRows
        .filter((r) => r.reminder_type !== "manual")
        .map((r) => r.user_id),
    ),
  );
  const prefsByUserId = store.loadUserAutoScanReminders
    ? await store.loadUserAutoScanReminders(autoUserIds)
    : {};

  let delivered = 0;
  let sentRows = 0;
  let cancelledRows = 0;
  let failedRows = 0;

  for (const alert of claimedRows) {
    const lease = alert.processing_at ?? nowIso;
    if (alert.reminder_type !== "manual") {
      if (prefsByUserId[alert.user_id] === false) {
        const cancelled = await store.markCancelled({
          id: alert.id,
          expectedProcessingAt: lease,
          nowIso: new Date().toISOString(),
          cancelledReason: "notifications_disabled",
        });
        if (cancelled) cancelledRows += 1;
        continue;
      }
      const trade = alert.trade_id ? tradesById[alert.trade_id] : undefined;
      const closure = !trade
        ? { closed: true, reason: "trade_missing" }
        : isTradeTerminalOrInvalidated(trade, alert.reminder_type);
      if (closure.closed) {
        const cancelled = await store.markCancelled({
          id: alert.id,
          expectedProcessingAt: lease,
          nowIso: new Date().toISOString(),
          cancelledReason: closure.reason,
        });
        if (cancelled) cancelledRows += 1;
        continue;
      }
    }

    const copy = notificationCopy(alert);
    const alreadyPushed = Boolean(alert.push_sent_at);
    let pushDispatched = alreadyPushed;
    let pushSentAt: string | null = alert.push_sent_at ?? null;

    try {
      if (!alreadyPushed) {
        const pushRes = await store.sendPush(alert.user_id, {
          title: copy.title,
          body: copy.body,
          url: "/scan",
          tag: copy.tag,
          requireInteraction: copy.requireInteraction,
        });

        const permanentCount = pushRes.permanentFailed ?? 0;
        const transientCount =
          pushRes.transientFailed ?? Math.max(0, pushRes.failed - permanentCount);

        if (pushRes.sent === 0 && pushRes.failed > 0) {
          const prevRetries = alert.retry_count ?? 0;
          const nextRetryCount = prevRetries + 1;
          const permanentStatus = transientCount === 0 && permanentCount > 0;
          const retryExhausted = nextRetryCount >= MAX_REMINDER_RETRIES;
          const terminal = permanentStatus || retryExhausted;
          const failTimeIso = new Date().toISOString();
          const updated = await store.markFailed({
            id: alert.id,
            expectedProcessingAt: lease,
            nowIso: failTimeIso,
            retryCount: nextRetryCount,
            nextRetryAt: terminal ? null : computeNextRetryIso(nextRetryCount, nowMs),
            lastError: permanentStatus
              ? "permanent_push_failure"
              : retryExhausted
                ? "retry_limit_exceeded"
                : "transient_push_failure",
            permanent: terminal,
            ...(terminal ? { notifiedAt: failTimeIso } : {}),
          });
          if (updated) {
            failedRows += 1;
            if (terminal) {
              try {
                await store.insertNotification({
                  user_id: alert.user_id,
                  type: copy.type,
                  trade_id: alert.trade_id,
                  scan_alert_id: alert.id,
                  title: copy.title,
                  body: copy.body,
                  url: "/scan",
                });
              } catch (notifErr) {
                console.warn("[push] in-app fallback notification insert failed", notifErr);
              }
            }
          }
          continue;
        }

        delivered += pushRes.sent;
        pushDispatched = true;
        if (pushRes.sent > 0) {
          pushSentAt = new Date().toISOString();
        }
      }

      // Record confirmed push delivery BEFORE attempting notification insert so a
      // notification write error cannot re-queue the row for a second push, and a
      // stale worker whose lease was reclaimed cannot duplicate notifications.
      const sentAtIso = new Date().toISOString();
      const markedSent = await store.markSent({
        id: alert.id,
        expectedProcessingAt: lease,
        nowIso: sentAtIso,
        pushSentAt,
      });
      if (!markedSent) {
        continue;
      }
      sentRows += 1;

      try {
        await store.insertNotification({
          user_id: alert.user_id,
          type: copy.type,
          trade_id: alert.trade_id,
          scan_alert_id: alert.id,
          title: copy.title,
          body: copy.body,
          url: "/scan",
        });
      } catch (notifErr) {
        console.warn("[push] notification mirror failed after send", notifErr);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "push_error";
      if (pushDispatched) {
        const retried = await store
          .markSent({
            id: alert.id,
            expectedProcessingAt: lease,
            nowIso: new Date().toISOString(),
            pushSentAt,
          })
          .catch(() => false);
        if (retried) sentRows += 1;
        else failedRows += 1;
      } else {
        const permanentStatus = msg === "push_not_configured";
        const prevRetries = alert.retry_count ?? 0;
        const nextRetryCount = prevRetries + 1;
        const terminal = permanentStatus || nextRetryCount >= MAX_REMINDER_RETRIES;
        const failTimeIso = new Date().toISOString();
        const marked = await store
          .markFailed({
            id: alert.id,
            expectedProcessingAt: lease,
            nowIso: failTimeIso,
            retryCount: nextRetryCount,
            nextRetryAt: terminal ? null : computeNextRetryIso(nextRetryCount, nowMs),
            lastError: msg.slice(0, 200) || "push_exception",
            permanent: terminal,
            ...(terminal ? { notifiedAt: failTimeIso } : {}),
          })
          .catch(() => false);
        if (marked && terminal) {
          try {
            await store.insertNotification({
              user_id: alert.user_id,
              type: copy.type,
              trade_id: alert.trade_id,
              scan_alert_id: alert.id,
              title: copy.title,
              body: copy.body,
              url: "/scan",
            });
          } catch (notifErr) {
            console.warn("[push] in-app fallback notification insert failed", notifErr);
          }
        }
        failedRows += 1;
      }
    }
  }

  return {
    claimed: claimedRows.length,
    delivered,
    sentRows,
    cancelledRows,
    failedRows,
  };
}

export async function dispatchDueScanAlerts(opts?: { limit?: number }) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return dispatchDueScanAlertsWithStore(createSupabaseReminderStore(supabaseAdmin), opts);
}
