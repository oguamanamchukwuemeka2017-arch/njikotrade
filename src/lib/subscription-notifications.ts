import { formatSubscriptionWatTime } from "@/lib/scan-entitlement";

export type SubscriptionNotificationMilestone =
  | "activated"
  | "before_7d"
  | "before_3d"
  | "before_24h"
  | "expired";

export type SubscriptionNotificationStatus =
  | "pending"
  | "processing"
  | "sent"
  | "cancelled"
  | "failed";

export type SubscriptionNotificationType =
  | "subscription_activated"
  | "subscription_expiring"
  | "subscription_expired";

export type SubscriptionNotificationCopy = {
  type: SubscriptionNotificationType;
  title: string;
  body: string;
  url: "/wallet#subscription";
  tag: string;
};

export type SubscriptionProfileEligibilityInput = {
  id: string;
  subscription_plan: string | null;
  subscription_daily_credits: number;
  subscription_expires_at: string | null;
  subscription_entitlement_id: string | null;
  subscription_notifications: boolean;
  auto_scan_reminders?: boolean;
};

export type SubscriptionEligibilityDecision =
  | { send: true }
  | {
      send: false;
      reason:
        | "profile_missing"
        | "notifications_disabled"
        | "superseded_by_renewal"
        | "superseded_by_closer_reminder"
        | "already_expired"
        | "plan_inactive"
        | "not_yet_due";
    };

const DAY_MS = 86_400_000;
const EXPIRY_EXTENSION_LEEWAY_MS = 60_000;

export const SUBSCRIPTION_NOTIFICATION_URL = "/wallet#subscription" as const;

export function isSubscriptionNotificationType(type: string | null | undefined): boolean {
  const t = String(type ?? "").trim();
  return (
    t === "subscription_activated" ||
    t === "subscription_expiring" ||
    t === "subscription_expired"
  );
}

/**
 * Authoritative advance reminder offsets (in days before expiry) per plan.
 * Expiration itself adds an `expired` milestone at exact `expiresAt`.
 */
export function getSubscriptionAdvanceReminderDays(planName: string): number[] {
  if (planName === "Yearly Pro") return [7, 1];
  if (planName === "Monthly Pro") return [3, 1];
  if (planName === "Weekly Pro") return [1];
  return [1];
}

export function buildSubscriptionNotificationCopy(args: {
  milestone: SubscriptionNotificationMilestone;
  entitlementId: string;
  planName: string;
  dailyCredits: number;
  expiresAtIso: string;
}): SubscriptionNotificationCopy {
  const plan = args.planName.trim() || "NjikoTrade";
  const daily = Math.max(0, Math.floor(Number(args.dailyCredits ?? 0)));
  const dailyText = daily.toLocaleString("en-US");
  const expiresLabel = formatSubscriptionWatTime(args.expiresAtIso) ?? "expiration";
  const tag = `sub-${args.milestone}-${args.entitlementId}`;

  if (args.milestone === "activated") {
    return {
      type: "subscription_activated",
      title: `${plan} active`,
      body:
        daily > 0
          ? `Your ${plan} subscription is active (${dailyText} daily CR until ${expiresLabel}). Your daily trading credits and premium benefits are available, while your permanent Wallet CR never expire.`
          : `Your ${plan} subscription is active. Your daily trading credits and premium benefits are available.`,
      url: SUBSCRIPTION_NOTIFICATION_URL,
      tag,
    };
  }

  if (args.milestone === "expired") {
    return {
      type: "subscription_expired",
      title: "Subscription expired",
      body:
        daily > 0
          ? `Your NjikoTrade ${plan} subscription has expired. Renew to restore your daily ${dailyText} subscription credits. Your permanent Wallet CR never expire.`
          : `Your NjikoTrade ${plan} subscription has expired. Renew to restore your daily subscription credits. Your permanent Wallet CR remain unaffected.`,
      url: SUBSCRIPTION_NOTIFICATION_URL,
      tag,
    };
  }

  if (args.milestone === "before_24h") {
    return {
      type: "subscription_expiring",
      title: `${plan} expires tomorrow`,
      body:
        daily > 0
          ? `Your ${plan} subscription expires tomorrow (${expiresLabel}). Renew to continue enjoying your daily ${dailyText} credits. Your permanent Wallet CR never expire.`
          : `Your ${plan} subscription expires tomorrow (${expiresLabel}). Renew to keep your daily credits active.`,
      url: SUBSCRIPTION_NOTIFICATION_URL,
      tag,
    };
  }

  const daysLabel = args.milestone === "before_7d" ? "7 days" : "3 days";
  return {
    type: "subscription_expiring",
    title: `${plan} expires in ${daysLabel}`,
    body:
      daily > 0
        ? `Your ${plan} subscription (${dailyText} daily CR) expires in ${daysLabel} on ${expiresLabel}. Renew anytime to keep your daily allowance — permanent Wallet CR never expire.`
        : `Your ${plan} subscription expires in ${daysLabel} on ${expiresLabel}. Renew anytime to keep your daily allowance.`,
    url: SUBSCRIPTION_NOTIFICATION_URL,
    tag,
  };
}

/**
 * Re-validates authoritative profile & entitlement state immediately before sending.
 * - Cancels stale advance/expiration notices if the entitlement was renewed or replaced.
 * - Allows `expired` notices even when Phase 9A cleanup already nulled `profiles.subscription_plan`.
 * - Suppresses older advance milestones when a closer advance milestone window is already active.
 */
export function evaluateSubscriptionNotificationEligibility(args: {
  milestone: SubscriptionNotificationMilestone;
  entitlementId: string;
  rowExpiresAtIso: string;
  profile: SubscriptionProfileEligibilityInput | null | undefined;
  nowMs?: number;
}): SubscriptionEligibilityDecision {
  const { profile, milestone, entitlementId, rowExpiresAtIso } = args;
  const nowMs = args.nowMs ?? Date.now();

  if (!profile) {
    return { send: false, reason: "profile_missing" };
  }
  if (profile.subscription_notifications === false) {
    return { send: false, reason: "notifications_disabled" };
  }

  const rowExpMs = Date.parse(rowExpiresAtIso);
  if (!Number.isFinite(rowExpMs)) {
    return { send: false, reason: "plan_inactive" };
  }

  const profExpMs = profile.subscription_expires_at
    ? Date.parse(profile.subscription_expires_at)
    : null;
  const entitlementReplaced = Boolean(
    profile.subscription_entitlement_id &&
      profile.subscription_entitlement_id !== entitlementId,
  );
  const expiryExtended = Boolean(
    profExpMs != null &&
      Number.isFinite(profExpMs) &&
      profExpMs > rowExpMs + EXPIRY_EXTENSION_LEEWAY_MS,
  );

  if (milestone === "activated") {
    if (entitlementReplaced) {
      return { send: false, reason: "superseded_by_renewal" };
    }
    if (nowMs >= rowExpMs) {
      return { send: false, reason: "already_expired" };
    }
    return { send: true };
  }

  if (milestone === "expired") {
    if (entitlementReplaced || expiryExtended) {
      return { send: false, reason: "superseded_by_renewal" };
    }
    if (nowMs < rowExpMs) {
      return { send: false, reason: "not_yet_due" };
    }
    return { send: true };
  }

  // Advance milestones (`before_7d`, `before_3d`, `before_24h`) require the active
  // entitlement to still match and not yet have expired.
  if (entitlementReplaced || expiryExtended) {
    return { send: false, reason: "superseded_by_renewal" };
  }
  if (nowMs >= rowExpMs) {
    return { send: false, reason: "already_expired" };
  }
  if (
    !profile.subscription_plan ||
    (profExpMs != null && Number.isFinite(profExpMs) && profExpMs <= nowMs)
  ) {
    return { send: false, reason: "plan_inactive" };
  }

  if ((milestone === "before_7d" || milestone === "before_3d") && nowMs >= rowExpMs - DAY_MS) {
    return { send: false, reason: "superseded_by_closer_reminder" };
  }

  return { send: true };
}
