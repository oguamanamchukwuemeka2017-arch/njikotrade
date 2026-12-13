import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { activeWatchesQueryKey } from "@/components/ActiveWatches";
import { primeAlertSound } from "@/lib/alert-sound";
import type { DynamicReminderKind, ParsedScanReminder } from "@/lib/dynamic-scan-reminders";
import {
  getLastKnownSwScopeConflict,
  pushEnvironment,
  pushSupported,
  usePushNotifications,
} from "@/lib/push";
import { PUSH_UNAVAILABLE_CONFLICT_MESSAGE } from "@/lib/push-health";
import { sanitizeSafetyUserMessage } from "@/lib/result-display";
import {
  activateScanReminder,
  cancelScanReminder,
  getScanRemindersForTrade,
} from "@/lib/scan-reminders.functions";

export type ClientScanAlertRecord = {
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
  reminder_type: "manual" | DynamicReminderKind;
  status: "pending" | "processing" | "sent" | "cancelled" | "failed";
  cancelled_reason?: string | null;
  updated_at: string;
};

export type ReminderControlState =
  | "notify_me"
  | "scheduling"
  | "reminder_set"
  | "cancelled"
  | "delivered"
  | "unavailable"
  | "permission_denied";

export type ReminderControlView = {
  state: ReminderControlState;
  label: string;
  reason?: string | null;
  alert?: ClientScanAlertRecord | null;
};

export function scanRemindersQueryKey(tradeId?: string | null, scanJobId?: string | null) {
  return ["scan-reminders", tradeId ?? null, scanJobId ?? null] as const;
}

/**
 * Selects the authoritative server reminder record matching THIS scan identity
 * (`scan_job_id` when queued, or `scan_job_id === null` when synchronous).
 */
export function selectScanReminderForKind(
  reminders: readonly ClientScanAlertRecord[],
  kind: DynamicReminderKind,
  scanJobId?: string | null,
): ClientScanAlertRecord | null {
  const scoped = reminders.filter((r) => {
    if (r.reminder_type !== kind) return false;
    if (scanJobId) return r.scan_job_id === scanJobId;
    return r.scan_job_id === null;
  });
  if (!scoped.length) return null;

  const active = scoped.find(
    (r) =>
      !r.dismissed &&
      r.notified_at == null &&
      (r.status === "pending" || r.status === "processing" || r.status === "failed"),
  );
  if (active) return active;

  const sent = scoped.find((r) => r.status === "sent" || r.notified_at != null);
  if (sent) return sent;

  return scoped[0] ?? null;
}

export function resolveScanReminderState(args: {
  serverRow: ClientScanAlertRecord | null;
  parsedReminder: ParsedScanReminder | null;
  invalidationBlocked?: boolean;
  invalidationReason?: string | null;
  sample?: boolean;
  masterEnabled?: boolean;
  permission?: NotificationPermission | "unsupported";
  busy?: boolean;
  localDenied?: boolean;
  localError?: string | null;
  nowMs?: number;
}): ReminderControlView {
  const nowMs = args.nowMs ?? Date.now();

  if (args.busy) {
    return { state: "scheduling", label: "Scheduling…", alert: args.serverRow };
  }

  if (
    args.serverRow &&
    (args.serverRow.status === "sent" || args.serverRow.notified_at != null)
  ) {
    return {
      state: "delivered",
      label: "Delivered",
      alert: args.serverRow,
    };
  }

  if (
    args.serverRow &&
    !args.serverRow.dismissed &&
    args.serverRow.notified_at == null &&
    (args.serverRow.status === "pending" ||
      args.serverRow.status === "processing" ||
      args.serverRow.status === "failed")
  ) {
    return {
      state: "reminder_set",
      label: "Reminder set",
      alert: args.serverRow,
    };
  }

  if (args.sample) {
    return {
      state: "unavailable",
      label: "Unavailable",
      reason: "Sample scans are read-only previews.",
    };
  }

  if (args.invalidationBlocked) {
    const sanitized = sanitizeSafetyUserMessage(args.invalidationReason);
    return {
      state: "unavailable",
      label: "Unavailable",
      reason: sanitized || "Setup is invalidated or closed — reminder unavailable.",
    };
  }

  if (!args.parsedReminder) {
    return {
      state: "unavailable",
      label: "Unavailable",
      reason: "No explicit future time was provided — reminder unavailable for qualitative or missing timing.",
    };
  }

  if (args.parsedReminder.remindAt.getTime() <= nowMs) {
    return {
      state: "unavailable",
      label: "Unavailable",
      reason: "Deadline has already passed.",
    };
  }

  if (args.masterEnabled === false) {
    return {
      state: "unavailable",
      label: "Unavailable",
      reason: "Scan reminder notifications are paused in Settings.",
    };
  }

  if (args.localDenied || args.permission === "denied") {
    return {
      state: "permission_denied",
      label: "Permission denied",
      reason:
        "Notifications are blocked in your browser settings. Enable site notifications to activate push alerts.",
    };
  }

  if (args.localError) {
    return {
      state: "unavailable",
      label: "Unavailable",
      reason: args.localError,
    };
  }

  if (args.serverRow?.status === "cancelled") {
    return {
      state: "cancelled",
      label: "Cancelled",
      reason: "Cancelled — tap Notify me to schedule again.",
      alert: args.serverRow,
    };
  }

  return {
    state: "notify_me",
    label: "Notify me",
    alert: args.serverRow,
  };
}

export function getReminderPlatformNotice(options?: { swScopeConflict?: boolean }): string | null {
  if (typeof window === "undefined") return null;
  const env = pushEnvironment();
  if (env.iosNeedsInstall) {
    return "iPhone: tap Share → Add to Home Screen, then open from the icon for lock-screen push alerts. Saved reminders still chime while open.";
  }
  if (!pushSupported()) {
    return "Background Web Push is unavailable here; saved reminders appear in-app and chime while open. Closed-app push alerts use default OS sounds (Android APK closed-app push is not enabled yet).";
  }
  if (options?.swScopeConflict ?? getLastKnownSwScopeConflict()) {
    return PUSH_UNAVAILABLE_CONFLICT_MESSAGE;
  }
  return null;
}

export function useTradeScanReminders(args: {
  tradeId?: string | null;
  scanJobId?: string | null;
  enabled: boolean;
}) {
  const fetchReminders = useServerFn(getScanRemindersForTrade);
  const queryEnabled =
    args.enabled && Boolean(args.tradeId) && args.tradeId !== "sample";

  return useQuery({
    queryKey: scanRemindersQueryKey(args.tradeId, args.scanJobId),
    enabled: queryEnabled,
    queryFn: async () => {
      const res = await fetchReminders({
        data: {
          trade_id: args.tradeId as string,
          scan_job_id: args.scanJobId ?? null,
        },
      });
      if (!res.ok) return [] as ClientScanAlertRecord[];
      return res.reminders as ClientScanAlertRecord[];
    },
  });
}

export function useScanReminderController(args: {
  tradeId?: string | null;
  scanJobId?: string | null;
  enabled: boolean;
}) {
  const qc = useQueryClient();
  const activateFn = useServerFn(activateScanReminder);
  const cancelFn = useServerFn(cancelScanReminder);
  const remindersQuery = useTradeScanReminders(args);
  const push = usePushNotifications(args.enabled);

  const [localDenied, setLocalDenied] = useState(false);
  const [errorsByKind, setErrorsByKind] = useState<Partial<Record<DynamicReminderKind, string>>>({});
  const [busyKind, setBusyKind] = useState<DynamicReminderKind | null>(null);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: scanRemindersQueryKey(args.tradeId, args.scanJobId) });
    qc.invalidateQueries({ queryKey: activeWatchesQueryKey });
  };

  const activateMutation = useMutation({
    mutationFn: async (kind: DynamicReminderKind) => {
      if (!args.tradeId || args.tradeId === "sample") {
        throw new Error("Sample scans cannot schedule reminders.");
      }
      setBusyKind(kind);
      setErrorsByKind((prev) => ({ ...prev, [kind]: undefined }));
      primeAlertSound();

      // Never repeatedly prompt if user has already denied notification permission.
      if (typeof Notification !== "undefined" && Notification.permission === "denied") {
        setLocalDenied(true);
        throw new Error("permission_denied");
      }

      if (push.supported && push.permission === "default" && !push.swScopeConflict) {
        try {
          await push.enable();
        } catch (err) {
          const permAfter =
            typeof Notification !== "undefined" ? Notification.permission : "denied";
          if (permAfter === "denied") {
            setLocalDenied(true);
            throw new Error("permission_denied");
          }
          // Preserve in-app reminder scheduling when push is blocked by a browser SW conflict.
          if (!(err instanceof Error && err.message === PUSH_UNAVAILABLE_CONFLICT_MESSAGE)) {
            throw new Error("Notification permission is needed before scheduling a push reminder.");
          }
        }
      } else if (
        push.supported &&
        push.permission === "granted" &&
        push.reconnectNeeded &&
        !push.swScopeConflict
      ) {
        // Silently re-sync expired/missing push endpoint when permission is already granted and no conflict exists.
        await push.reconnect().catch(() => undefined);
      }

      const res = await activateFn({
        data: {
          trade_id: args.tradeId,
          scan_job_id: args.scanJobId ?? null,
          reminder_type: kind,
        },
      });
      if (!res.ok) {
        throw new Error(res.reason || "Could not schedule reminder.");
      }
      return res;
    },
    onSuccess: () => {
      invalidateAll();
    },
    onError: (err, kind) => {
      const msg = err instanceof Error ? err.message : "Could not schedule reminder.";
      if (msg !== "permission_denied") {
        setErrorsByKind((prev) => ({ ...prev, [kind]: msg }));
      }
    },
    onSettled: () => {
      setBusyKind(null);
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (kind: DynamicReminderKind) => {
      if (!args.tradeId || args.tradeId === "sample") return;
      setBusyKind(kind);
      setErrorsByKind((prev) => ({ ...prev, [kind]: undefined }));
      const res = await cancelFn({
        data: {
          trade_id: args.tradeId,
          scan_job_id: args.scanJobId ?? null,
          reminder_type: kind,
          reason: "user_cancelled",
        },
      });
      if (!res.ok) {
        throw new Error(res.reason || "Could not cancel reminder.");
      }
      return res;
    },
    onSuccess: () => {
      invalidateAll();
    },
    onError: (err, kind) => {
      const msg = err instanceof Error ? err.message : "Could not cancel reminder.";
      setErrorsByKind((prev) => ({ ...prev, [kind]: msg }));
    },
    onSettled: () => {
      setBusyKind(null);
    },
  });

  const list = remindersQuery.data ?? [];

  return {
    permission: push.permission,
    pushSupported: push.supported,
    localDenied,
    isLoading: remindersQuery.isLoading,
    getRow: (kind: DynamicReminderKind) =>
      selectScanReminderForKind(list, kind, args.scanJobId),
    getError: (kind: DynamicReminderKind) => errorsByKind[kind] ?? null,
    isBusy: (kind: DynamicReminderKind) => busyKind === kind,
    activate: (kind: DynamicReminderKind) => activateMutation.mutate(kind),
    cancel: (kind: DynamicReminderKind) => cancelMutation.mutate(kind),
  };
}
