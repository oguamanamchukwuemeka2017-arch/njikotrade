import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";

export { parseNotificationDestination, type ParsedNotificationDestination } from "@/lib/notification-links";
export { isSubscriptionNotificationType } from "@/lib/subscription-notifications";

export type AppNotification = {
  id: string;
  type: string;
  title: string;
  body: string;
  url: string;
  read_at: string | null;
  created_at: string;
  scan_alert_id?: string | null;
  community_reminder_id?: string | null;
  subscription_notification_id?: string | null;
};

const REMINDER_NOTIFICATION_TYPES = new Set([
  "check_back",
  "setup_expiry",
  "scan_alert",
  "community_outcome_reminder",
  "subscription_activated",
  "subscription_expiring",
  "subscription_expired",
]);

export function isReminderNotificationType(type: string | null | undefined): boolean {
  return REMINDER_NOTIFICATION_TYPES.has(String(type ?? "").trim());
}

/**
 * Identifies newly delivered, unread reminder notifications on refetch while
 * preventing duplicate chimes across reloads, polling, or watch-timer overlap.
 */
export function collectFreshReminderNotifications(
  notifications: AppNotification[],
  seenIds: Set<string>,
  isInitialSnapshot: boolean,
  claimKey: (key: string) => boolean,
  prefs?: {
    autoScanReminders?: boolean;
    communityOutcomeReminders?: boolean;
    subscriptionNotifications?: boolean;
  },
): AppNotification[] {
  const fresh: AppNotification[] = [];
  for (const n of notifications) {
    const alreadySeen = seenIds.has(n.id);
    seenIds.add(n.id);
    if (isInitialSnapshot || alreadySeen || n.read_at != null) continue;
    if (!isReminderNotificationType(n.type)) continue;
    if (
      (n.type === "check_back" || n.type === "setup_expiry") &&
      prefs?.autoScanReminders === false
    ) {
      continue;
    }
    if (
      n.type === "community_outcome_reminder" &&
      prefs?.communityOutcomeReminders === false
    ) {
      continue;
    }
    if (
      (n.type === "subscription_activated" ||
        n.type === "subscription_expiring" ||
        n.type === "subscription_expired") &&
      prefs?.subscriptionNotifications === false
    ) {
      continue;
    }
    const keys = [
      `notif:${n.id}`,
      ...(n.scan_alert_id ? [`watch:${n.scan_alert_id}`] : []),
      ...(n.community_reminder_id ? [`comm:${n.community_reminder_id}`] : []),
      ...(n.subscription_notification_id ? [`subn:${n.subscription_notification_id}`] : []),
    ];
    if (keys.every((k) => claimKey(k))) {
      fresh.push(n);
    }
  }
  return fresh;
}

export function useNotifications() {
  const session = useSession();
  const userId = session?.user.id;
  return useQuery({
    queryKey: ["notifications", userId],
    enabled: !!userId,
    refetchInterval: 15_000,
    staleTime: 10_000,
    queryFn: async (): Promise<AppNotification[]> => {
      const { data, error } = await supabase
        .from("notifications")
        .select("id,type,title,body,url,read_at,created_at,scan_alert_id,community_reminder_id,subscription_notification_id")
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) throw error;
      return (data ?? []) as AppNotification[];
    },
  });
}

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  const session = useSession();
  return useMutation({
    mutationFn: async () => {
      const uid = session?.user.id;
      if (!uid) return;
      await supabase
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .is("read_at", null)
        .eq("user_id", uid);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
  });
}
