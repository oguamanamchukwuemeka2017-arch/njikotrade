/**
 * Server-only Admin Retention, Reactivation, Engagement, and Referral/Affiliate
 * analytics & foundation controls (Workstreams C, G, H, I).
 *
 * All privileged reads/writes use `supabaseAdmin` (service_role) and enforce
 * verified admin role + `requireAdminStepUp` + sanitized `recordAdminAuditServer`.
 *
 * CRITICAL SAFETY GUARANTEES:
 * - Reactivation & Engagement campaigns are draft/preview/test-mode foundation ONLY.
 *   Real external emails/pushes are NEVER dispatched and no production schedules are activated.
 * - Referral & Affiliate controls NEVER auto-issue credits, cash, or payouts.
 * - `REFERRER_REWARD = 5` and `REFERRED_REWARD = 50` are preserved.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { recordAdminAuditServer, requireAdminStepUp } from "@/lib/admin-security.server";

export const REFERRER_REWARD = 5;
export const REFERRED_REWARD = 50;

export type StepUpContext = {
  stepUpToken?: string | null;
  authSessionId?: string | null;
};

// ---------------------------------------------------------------------------
// Input & Domain Types (Workstream C)
// ---------------------------------------------------------------------------

export type RetentionProfileRow = {
  id: string;
  handle: string | null;
  display_name: string | null;
  created_at: string;
  timezone: string | null;
  free_scans_remaining: number;
  onboarding_free_scans_granted: number;
  onboarding_free_scans_used: number;
  subscription_plan: string | null;
  subscription_expires_at: string | null;
  subscription_notifications: boolean;
  auto_scan_reminders: boolean;
  community_outcome_reminders: boolean;
  marketing_opt_out?: boolean;
  marketing_email_opt_in_at?: string | null;
  marketing_email_unsubscribed?: boolean;
  marketing_push_opt_in?: boolean;
  marketing_push_unsubscribed?: boolean;
  referred_by: string | null;
};

export type RetentionEventRow = {
  user_id: string;
  created_at: string;
  source?: string | null;
  is_automated?: boolean;
};

export type RetentionPaymentRow = {
  id: string;
  user_id: string;
  amount: number;
  currency: string;
  kind: string;
  plan_id: string | null;
  status: string;
  confirmed_at: string | null;
  created_at: string;
  ngn_equivalent?: number | null;
};

export type ActivityMetrics = {
  totalRegistered: number;
  excludedAdminCount: number;
  newRegistrations24h: number;
  newRegistrations7d: number;
  newRegistrations30d: number;
  dau: number;
  wau: number;
  mau: number;
  stickinessDauMauPct: number | null;
  returningCustomers: number;
  scanCompleters: number;
  communityParticipants: number;
  activeSubscribers: number;
  expiredSubscribers: number;
  firstTimeBuyers: number;
  repeatBuyers: number;
  usersWithUnusedFreeScans: number;
  totalUnusedFreeScans: number;
};

export type CohortRow = {
  cohortWeek: string;
  cohortSize: number;
  day1Eligible: number;
  day1Retained: number;
  day1Pct: number | null;
  day7Eligible: number;
  day7Retained: number;
  day7Pct: number | null;
  day30Eligible: number;
  day30Retained: number;
  day30Pct: number | null;
};

export type RetentionAndChurnMetrics = {
  day1RetentionPct: number | null;
  day7RetentionPct: number | null;
  day30RetentionPct: number | null;
  day1CohortSample: number;
  day7CohortSample: number;
  day30CohortSample: number;
  cohorts: CohortRow[];
  expiring7dCount: number;
  expired30dCount: number;
  manualRepurchasesCount: number;
  renewalsCount: number;
  repeatPurchaseRatePct: number | null;
  churnRatePct: number | null;
  inactive7dCount: number;
  inactive14dCount: number;
  inactive30dCount: number;
  inactive60dCount: number;
  ltvEstimateNgn: number | null;
  payingUsersCount: number;
  caveats: string[];
};

export const ALL_RETENTION_SEGMENTS = [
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
] as const;

export type RetentionSegmentKey = (typeof ALL_RETENTION_SEGMENTS)[number];

export type SegmentSummary = {
  key: RetentionSegmentKey;
  label: string;
  description: string;
  count: number;
  caveat: string | null;
};

export type SegmentPreviewUser = {
  userId: string;
  handle: string;
  displayName: string | null;
  createdAt: string;
  lastActivityAt: string | null;
  freeScansRemaining: number;
  subscriptionPlan: string | null;
  subscriptionExpiresAt: string | null;
  confirmedPayments: number;
  marketingOptOut: boolean;
};

export type RetentionOverviewResult = {
  generatedAt: string;
  activity: ActivityMetrics;
  retention: RetentionAndChurnMetrics;
  segments: SegmentSummary[];
};

// ---------------------------------------------------------------------------
// Pure Helpers (Workstream C — exported for unit tests)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

function isAutomatedSource(source?: string | null, isAutomated?: boolean): boolean {
  if (isAutomated) return true;
  if (!source) return false;
  const s = source.toLowerCase().trim();
  return s === "system" || s === "cron" || s === "automated" || s === "worker" || s === "reconcile";
}

function toDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function toWeekKey(ms: number): string {
  const d = new Date(ms);
  const utcDay = d.getUTCDay();
  const diff = d.getUTCDate() - utcDay + (utcDay === 0 ? -6 : 1);
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
  return monday.toISOString().slice(0, 10);
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export type ComputeRetentionInput = {
  nowMs?: number;
  profiles: RetentionProfileRow[];
  adminUserIds?: Set<string>;
  scanEvents: RetentionEventRow[];
  tradeEvents: RetentionEventRow[];
  commentEvents: RetentionEventRow[];
  communitySharedUserIds?: Set<string>;
  payments: RetentionPaymentRow[];
};

type UserIndex = {
  profile: RetentionProfileRow;
  createdMs: number;
  activityDays: Set<string>;
  activityTimestamps: number[];
  lastActivityMs: number | null;
  scanCount: number;
  tradeCount: number;
  commentCount30d: number;
  confirmedPayments: RetentionPaymentRow[];
  isActiveSub: boolean;
  isExpiring7d: boolean;
  isExpiredSub: boolean;
};

function buildUserIndex(input: ComputeRetentionInput): {
  nowMs: number;
  excludedAdminCount: number;
  users: UserIndex[];
  byUserId: Map<string, UserIndex>;
} {
  const nowMs = input.nowMs ?? Date.now();
  const adminIds = input.adminUserIds ?? new Set<string>();
  const sharedIds = input.communitySharedUserIds ?? new Set<string>();
  const excludedAdminCount = input.profiles.filter((p) => adminIds.has(p.id)).length;
  const nonAdminProfiles = input.profiles.filter(
    (p) =>
      !adminIds.has(p.id) &&
      !(p as { is_official?: boolean }).is_official &&
      p.id !== "00000000-0000-4000-8000-000000000001",
  );

  const byUserId = new Map<string, UserIndex>();
  for (const p of nonAdminProfiles) {
    const expMs = p.subscription_expires_at ? Date.parse(p.subscription_expires_at) : NaN;
    const isActiveSub = Boolean(p.subscription_plan) && Number.isFinite(expMs) && expMs > nowMs;
    const isExpiring7d = isActiveSub && expMs <= nowMs + 7 * DAY_MS;
    const isExpiredSub = Number.isFinite(expMs) && expMs <= nowMs;

    byUserId.set(p.id, {
      profile: p,
      createdMs: Date.parse(p.created_at) || nowMs,
      activityDays: new Set<string>(),
      activityTimestamps: [],
      lastActivityMs: null,
      scanCount: 0,
      tradeCount: 0,
      commentCount30d: 0,
      confirmedPayments: [],
      isActiveSub,
      isExpiring7d,
      isExpiredSub,
    });
  }

  const recordEvent = (userId: string, createdAt: string, kind: "scan" | "trade" | "comment" | "checkout") => {
    const u = byUserId.get(userId);
    if (!u) return;
    const ms = Date.parse(createdAt);
    if (!Number.isFinite(ms)) return;
    u.activityDays.add(toDayKey(ms));
    u.activityTimestamps.push(ms);
    if (u.lastActivityMs === null || ms > u.lastActivityMs) {
      u.lastActivityMs = ms;
    }
    if (kind === "scan") u.scanCount += 1;
    if (kind === "trade") u.tradeCount += 1;
    if (kind === "comment" && ms >= nowMs - 30 * DAY_MS) u.commentCount30d += 1;
  };

  for (const ev of input.scanEvents) {
    if (!isAutomatedSource(ev.source, ev.is_automated)) {
      recordEvent(ev.user_id, ev.created_at, "scan");
    }
  }
  for (const ev of input.tradeEvents) {
    if (!isAutomatedSource(ev.source, ev.is_automated)) {
      recordEvent(ev.user_id, ev.created_at, "trade");
    }
  }
  for (const ev of input.commentEvents) {
    if (!isAutomatedSource(ev.source, ev.is_automated)) {
      recordEvent(ev.user_id, ev.created_at, "comment");
    }
  }
  for (const pay of input.payments) {
    recordEvent(pay.user_id, pay.created_at, "checkout");
    if (pay.status === "confirmed") {
      const u = byUserId.get(pay.user_id);
      if (u) u.confirmedPayments.push(pay);
    }
  }
  for (const uid of sharedIds) {
    const u = byUserId.get(uid);
    if (u && u.commentCount30d === 0) {
      u.commentCount30d += 1;
    }
  }

  return { nowMs, excludedAdminCount, users: Array.from(byUserId.values()), byUserId };
}

/**
 * Pure helper: computes activity metrics from meaningful user events.
 * DAU/WAU/MAU are strictly derived from scans, trades, comments, and checkouts
 * (never total registered users), excluding admins and automated jobs.
 */
export function computeActivityMetrics(input: ComputeRetentionInput): ActivityMetrics {
  const { nowMs, excludedAdminCount, users } = buildUserIndex(input);
  const dauCutoff = nowMs - DAY_MS;
  const wauCutoff = nowMs - 7 * DAY_MS;
  const mauCutoff = nowMs - 30 * DAY_MS;

  let newRegistrations24h = 0;
  let newRegistrations7d = 0;
  let newRegistrations30d = 0;
  let dau = 0;
  let wau = 0;
  let mau = 0;
  let returningCustomers = 0;
  let scanCompleters = 0;
  let communityParticipants = 0;
  let activeSubscribers = 0;
  let expiredSubscribers = 0;
  let firstTimeBuyers = 0;
  let repeatBuyers = 0;
  let usersWithUnusedFreeScans = 0;
  let totalUnusedFreeScans = 0;

  for (const u of users) {
    if (u.createdMs >= dauCutoff) newRegistrations24h += 1;
    if (u.createdMs >= wauCutoff) newRegistrations7d += 1;
    if (u.createdMs >= mauCutoff) newRegistrations30d += 1;

    if (u.activityTimestamps.some((t) => t >= dauCutoff)) dau += 1;
    if (u.activityTimestamps.some((t) => t >= wauCutoff)) wau += 1;
    if (u.activityTimestamps.some((t) => t >= mauCutoff)) mau += 1;

    if (u.activityDays.size >= 2) returningCustomers += 1;
    if (u.scanCount > 0 || u.tradeCount > 0) scanCompleters += 1;
    if (u.commentCount30d > 0) communityParticipants += 1;
    if (u.isActiveSub) activeSubscribers += 1;
    else if (u.isExpiredSub) expiredSubscribers += 1;

    if (u.confirmedPayments.length === 1) firstTimeBuyers += 1;
    else if (u.confirmedPayments.length >= 2) repeatBuyers += 1;

    if ((u.profile.free_scans_remaining ?? 0) > 0) {
      usersWithUnusedFreeScans += 1;
      totalUnusedFreeScans += u.profile.free_scans_remaining ?? 0;
    }
  }

  return {
    totalRegistered: users.length,
    excludedAdminCount,
    newRegistrations24h,
    newRegistrations7d,
    newRegistrations30d,
    dau,
    wau,
    mau,
    stickinessDauMauPct: mau > 0 ? round1((dau / mau) * 100) : null,
    returningCustomers,
    scanCompleters,
    communityParticipants,
    activeSubscribers,
    expiredSubscribers,
    firstTimeBuyers,
    repeatBuyers,
    usersWithUnusedFreeScans,
    totalUnusedFreeScans,
  };
}

/**
 * Pure helper: computes cohort retention (D1/D7/D30, returning `null` when
 * cohort sample is unavailable), churn, renewal vs manual repurchase, and LTV.
 */
export function computeRetentionAndChurn(input: ComputeRetentionInput): RetentionAndChurnMetrics {
  const { nowMs, users } = buildUserIndex(input);

  const cohortMap = new Map<string, UserIndex[]>();
  for (const u of users) {
    const wk = toWeekKey(u.createdMs);
    const list = cohortMap.get(wk) ?? [];
    list.push(u);
    cohortMap.set(wk, list);
  }

  const sortedWeeks = Array.from(cohortMap.keys()).sort((a, b) => (a < b ? 1 : -1)).slice(0, 8);
  let totalD1Elig = 0;
  let totalD1Ret = 0;
  let totalD7Elig = 0;
  let totalD7Ret = 0;
  let totalD30Elig = 0;
  let totalD30Ret = 0;

  const cohorts: CohortRow[] = sortedWeeks.map((cohortWeek) => {
    const members = cohortMap.get(cohortWeek) ?? [];
    let d1Elig = 0;
    let d1Ret = 0;
    let d7Elig = 0;
    let d7Ret = 0;
    let d30Elig = 0;
    let d30Ret = 0;

    for (const u of members) {
      const ageDays = (nowMs - u.createdMs) / DAY_MS;
      if (ageDays >= 2) {
        d1Elig += 1;
        totalD1Elig += 1;
        if (u.activityTimestamps.some((t) => t >= u.createdMs + DAY_MS && t < u.createdMs + 2 * DAY_MS)) {
          d1Ret += 1;
          totalD1Ret += 1;
        }
      }
      if (ageDays >= 8) {
        d7Elig += 1;
        totalD7Elig += 1;
        if (u.activityTimestamps.some((t) => t >= u.createdMs + 6 * DAY_MS && t < u.createdMs + 9 * DAY_MS)) {
          d7Ret += 1;
          totalD7Ret += 1;
        }
      }
      if (ageDays >= 31) {
        d30Elig += 1;
        totalD30Elig += 1;
        if (u.activityTimestamps.some((t) => t >= u.createdMs + 28 * DAY_MS && t < u.createdMs + 35 * DAY_MS)) {
          d30Ret += 1;
          totalD30Ret += 1;
        }
      }
    }

    return {
      cohortWeek,
      cohortSize: members.length,
      day1Eligible: d1Elig,
      day1Retained: d1Ret,
      day1Pct: d1Elig > 0 ? round1((d1Ret / d1Elig) * 100) : null,
      day7Eligible: d7Elig,
      day7Retained: d7Ret,
      day7Pct: d7Elig > 0 ? round1((d7Ret / d7Elig) * 100) : null,
      day30Eligible: d30Elig,
      day30Retained: d30Ret,
      day30Pct: d30Elig > 0 ? round1((d30Ret / d30Elig) * 100) : null,
    };
  });

  let expiring7dCount = 0;
  let expired30dCount = 0;
  let activeSubCount = 0;
  let expiredSubCount = 0;
  let manualRepurchasesCount = 0;
  let renewalsCount = 0;
  let payingUsersCount = 0;
  let repeatBuyersCount = 0;
  let totalRevenueNgn = 0;
  let nonNgnMissingFxCount = 0;

  let inactive7dCount = 0;
  let inactive14dCount = 0;
  let inactive30dCount = 0;
  let inactive60dCount = 0;

  for (const u of users) {
    if (u.isActiveSub) {
      activeSubCount += 1;
      if (u.isExpiring7d) expiring7dCount += 1;
    } else if (u.isExpiredSub) {
      expiredSubCount += 1;
      const expMs = Date.parse(u.profile.subscription_expires_at ?? "");
      if (Number.isFinite(expMs) && expMs >= nowMs - 30 * DAY_MS) {
        expired30dCount += 1;
      }
    }

    if (u.confirmedPayments.length > 0) {
      payingUsersCount += 1;
      if (u.confirmedPayments.length >= 2) repeatBuyersCount += 1;

      const sortedPays = [...u.confirmedPayments].sort(
        (a, b) => Date.parse(a.confirmed_at ?? a.created_at) - Date.parse(b.confirmed_at ?? b.created_at),
      );
      for (let i = 0; i < sortedPays.length; i++) {
        const pay = sortedPays[i];
        if (pay.currency === "NGN") {
          totalRevenueNgn += Number(pay.amount) || 0;
        } else if (pay.ngn_equivalent && Number.isFinite(Number(pay.ngn_equivalent))) {
          totalRevenueNgn += Number(pay.ngn_equivalent);
        } else {
          nonNgnMissingFxCount += 1;
        }
        if (i > 0) {
          const prevMs = Date.parse(sortedPays[i - 1].confirmed_at ?? sortedPays[i - 1].created_at);
          const currMs = Date.parse(pay.confirmed_at ?? pay.created_at);
          const gapDays = (currMs - prevMs) / DAY_MS;
          if (gapDays <= 35) renewalsCount += 1;
          else manualRepurchasesCount += 1;
        }
      }
    }

    const refMs = u.lastActivityMs ?? u.createdMs;
    const inactiveDays = (nowMs - refMs) / DAY_MS;
    if (inactiveDays >= 7) inactive7dCount += 1;
    if (inactiveDays >= 14) inactive14dCount += 1;
    if (inactiveDays >= 30) inactive30dCount += 1;
    if (inactiveDays >= 60) inactive60dCount += 1;
  }

  const caveats: string[] = [];
  if (totalD1Elig === 0) caveats.push("Day 1 retention unavailable: no cohort has reached 2 days of age.");
  if (totalD7Elig === 0) caveats.push("Day 7 retention unavailable: no cohort has reached 8 days of age.");
  if (totalD30Elig === 0) caveats.push("Day 30 retention unavailable: no cohort has reached 31 days of age.");
  if (nonNgnMissingFxCount > 0) {
    caveats.push(`${nonNgnMissingFxCount} non-NGN confirmed payment(s) lack NGN FX conversion and are excluded from LTV NGN.`);
  }
  if (payingUsersCount === 0) {
    caveats.push("LTV and repeat purchase rate unavailable: 0 confirmed paying users in window.");
  }

  const subDenominator = activeSubCount + expiredSubCount;

  return {
    day1RetentionPct: totalD1Elig > 0 ? round1((totalD1Ret / totalD1Elig) * 100) : null,
    day7RetentionPct: totalD7Elig > 0 ? round1((totalD7Ret / totalD7Elig) * 100) : null,
    day30RetentionPct: totalD30Elig > 0 ? round1((totalD30Ret / totalD30Elig) * 100) : null,
    day1CohortSample: totalD1Elig,
    day7CohortSample: totalD7Elig,
    day30CohortSample: totalD30Elig,
    cohorts,
    expiring7dCount,
    expired30dCount,
    manualRepurchasesCount,
    renewalsCount,
    repeatPurchaseRatePct: payingUsersCount > 0 ? round1((repeatBuyersCount / payingUsersCount) * 100) : null,
    churnRatePct: subDenominator > 0 ? round1((expiredSubCount / subDenominator) * 100) : null,
    inactive7dCount,
    inactive14dCount,
    inactive30dCount,
    inactive60dCount,
    ltvEstimateNgn: payingUsersCount > 0 ? Math.round(totalRevenueNgn / payingUsersCount) : null,
    payingUsersCount,
    caveats,
  };
}

const SEGMENT_META: Record<RetentionSegmentKey, { label: string; description: string; caveat: string | null }> = {
  newly_registered: {
    label: "Newly Registered (<=7d)",
    description: "Non-admin users registered in the last 7 days.",
    caveat: null,
  },
  never_scanned: {
    label: "Never Scanned",
    description: "Registered users with 0 recorded scan jobs and 0 trades.",
    caveat: "Legacy pre-scan_jobs users without trades are included.",
  },
  unused_free_scans: {
    label: "Unused Free Scans",
    description: "Users with free scans remaining who have not used any scan yet.",
    caveat: null,
  },
  partial_free_scans: {
    label: "Partial Free Scans",
    description: "Users who have used at least one scan and still have free scans remaining.",
    caveat: null,
  },
  completed_free_scans: {
    label: "Completed Free Scans",
    description: "Users with 0 free scans remaining after using granted scans.",
    caveat: null,
  },
  never_purchased: {
    label: "Never Purchased",
    description: "Users with 0 confirmed payment intents.",
    caveat: null,
  },
  active_subscribers: {
    label: "Active Subscribers",
    description: "Users with an active subscription_plan and future subscription_expires_at.",
    caveat: null,
  },
  expiring_subscribers: {
    label: "Expiring Subscribers (<=7d)",
    description: "Active subscribers whose plan expires within the next 7 days.",
    caveat: null,
  },
  expired_subscribers: {
    label: "Expired Subscribers",
    description: "Users whose subscription_expires_at is in the past.",
    caveat: null,
  },
  former_paying: {
    label: "Former Paying",
    description: "Users with >=1 confirmed payment who do not currently have an active subscription.",
    caveat: null,
  },
  repeat_buyers: {
    label: "Repeat Buyers",
    description: "Users with >=2 confirmed payment intents.",
    caveat: null,
  },
  inactive_7d: {
    label: "Inactive 7d+",
    description: "Users with no meaningful activity (or registration) in the last 7 days.",
    caveat: null,
  },
  inactive_14d: {
    label: "Inactive 14d+",
    description: "Users with no meaningful activity in the last 14 days.",
    caveat: null,
  },
  inactive_30d: {
    label: "Inactive 30d+",
    description: "Users with no meaningful activity in the last 30 days.",
    caveat: null,
  },
  inactive_60d: {
    label: "Inactive 60d+",
    description: "Users with no meaningful activity in the last 60 days.",
    caveat: null,
  },
  active_community: {
    label: "Active Community (30d)",
    description: "Users who posted comments or shared trades in the last 30 days.",
    caveat: null,
  },
};

function matchesSegment(u: UserIndex, segmentKey: RetentionSegmentKey, nowMs: number): boolean {
  const refMs = u.lastActivityMs ?? u.createdMs;
  const inactiveDays = (nowMs - refMs) / DAY_MS;
  const freeRem = u.profile.free_scans_remaining ?? 0;
  const freeUsed = u.profile.onboarding_free_scans_used ?? 0;
  const freeGranted = u.profile.onboarding_free_scans_granted ?? 0;
  const hasScanned = u.scanCount > 0 || u.tradeCount > 0 || freeUsed > 0;

  switch (segmentKey) {
    case "newly_registered":
      return u.createdMs >= nowMs - 7 * DAY_MS;
    case "never_scanned":
      return u.scanCount === 0 && u.tradeCount === 0;
    case "unused_free_scans":
      return freeRem > 0 && !hasScanned;
    case "partial_free_scans":
      return freeRem > 0 && hasScanned;
    case "completed_free_scans":
      return freeRem === 0 && (freeGranted > 0 || hasScanned);
    case "never_purchased":
      return u.confirmedPayments.length === 0;
    case "active_subscribers":
      return u.isActiveSub;
    case "expiring_subscribers":
      return u.isExpiring7d;
    case "expired_subscribers":
      return !u.isActiveSub && u.isExpiredSub;
    case "former_paying":
      return u.confirmedPayments.length > 0 && !u.isActiveSub;
    case "repeat_buyers":
      return u.confirmedPayments.length >= 2;
    case "inactive_7d":
      return inactiveDays >= 7;
    case "inactive_14d":
      return inactiveDays >= 14;
    case "inactive_30d":
      return inactiveDays >= 30;
    case "inactive_60d":
      return inactiveDays >= 60;
    case "active_community":
      return u.commentCount30d > 0;
  }
}

/**
 * Pure helper: evaluates all 16 required retention segments and returns counts + matched user lists.
 */
export function evaluateUserSegments(input: ComputeRetentionInput): {
  summaries: SegmentSummary[];
  membersBySegment: Record<RetentionSegmentKey, SegmentPreviewUser[]>;
} {
  const { nowMs, users } = buildUserIndex(input);
  const membersBySegment = {} as Record<RetentionSegmentKey, SegmentPreviewUser[]>;

  const summaries: SegmentSummary[] = ALL_RETENTION_SEGMENTS.map((key) => {
    const matched = users.filter((u) => matchesSegment(u, key, nowMs));
    membersBySegment[key] = matched
      .sort((a, b) => (b.lastActivityMs ?? b.createdMs) - (a.lastActivityMs ?? a.createdMs))
      .map((u) => ({
        userId: u.profile.id,
        handle: u.profile.handle ?? "unknown",
        displayName: u.profile.display_name ?? null,
        createdAt: u.profile.created_at,
        lastActivityAt: u.lastActivityMs ? new Date(u.lastActivityMs).toISOString() : null,
        freeScansRemaining: u.profile.free_scans_remaining ?? 0,
        subscriptionPlan: u.profile.subscription_plan ?? null,
        subscriptionExpiresAt: u.profile.subscription_expires_at ?? null,
        confirmedPayments: u.confirmedPayments.length,
        marketingOptOut: Boolean(u.profile.marketing_opt_out),
      }));

    const meta = SEGMENT_META[key];
    return {
      key,
      label: meta.label,
      description: meta.description,
      count: matched.length,
      caveat: meta.caveat,
    };
  });

  return { summaries, membersBySegment };
}

// ---------------------------------------------------------------------------
// Workstream G & H: Templates, Guardrails, and Campaign Management
// ---------------------------------------------------------------------------

export type CampaignKind = "reactivation" | "engagement";
export type CampaignChannel = "email" | "push" | "in_app" | "official_dm";
export type CampaignAudienceKey = RetentionSegmentKey | "all_eligible";
export type CampaignStatus = "draft" | "scheduled" | "paused" | "cancelled";

export type CampaignTemplateDef = {
  key: string;
  kind: CampaignKind;
  name: string;
  defaultChannel: CampaignChannel;
  defaultSegment: RetentionSegmentKey;
  isTransactional: boolean;
  subject: string;
  body: string;
  notes: string;
};

export const REACTIVATION_TEMPLATES: readonly CampaignTemplateDef[] = [
  {
    key: "welcome_back",
    kind: "reactivation",
    name: "Welcome back",
    defaultChannel: "email",
    defaultSegment: "inactive_14d",
    isTransactional: false,
    subject: "Your NjikoTrade journal is ready when you are",
    body: "Hi {{handle}}, your chart journal and past setups are waiting whenever you return to review your trading plan.",
    notes: "Optional marketing reactivation for 14d+ inactive users.",
  },
  {
    key: "complete_first_scan",
    kind: "reactivation",
    name: "Complete first AI scan",
    defaultChannel: "in_app",
    defaultSegment: "never_scanned",
    isTransactional: false,
    subject: "Try your first AI chart structure review",
    body: "Upload a clean chart screenshot to see key structure, invalidation levels, and risk sizing notes in seconds.",
    notes: "Nudge for registered users who have not completed a scan.",
  },
  {
    key: "use_remaining_free_scans",
    kind: "reactivation",
    name: "Use remaining free scans",
    defaultChannel: "push",
    defaultSegment: "partial_free_scans",
    isTransactional: false,
    subject: "You still have free AI scans available",
    body: "You have {{free_scans_remaining}} free scan(s) left in your account to review upcoming setups.",
    notes: "Reminder for users with partial free scans remaining.",
  },
  {
    key: "discover_improved_analysis",
    kind: "reactivation",
    name: "Discover improved trading analysis",
    defaultChannel: "email",
    defaultSegment: "inactive_30d",
    isTransactional: false,
    subject: "Updated chart timing & risk-sizing checks on NjikoTrade",
    body: "We refined our timeframe clocks and pre-trade risk validation so your journal entries stay consistent.",
    notes: "Product improvement update for 30d+ inactive traders.",
  },
  {
    key: "explore_academy",
    kind: "reactivation",
    name: "Explore Academy",
    defaultChannel: "in_app",
    defaultSegment: "inactive_7d",
    isTransactional: false,
    subject: "Explore new lessons in NjikoTrade Academy",
    body: "Browse structured video walkthroughs on risk management, session timing, and journaling discipline.",
    notes: "Educational reactivation.",
  },
  {
    key: "return_expired_subscription",
    kind: "reactivation",
    name: "Return to expired subscription",
    defaultChannel: "email",
    defaultSegment: "expired_subscribers",
    isTransactional: false,
    subject: "Your NjikoTrade subscription has ended",
    body: "Your daily scan allowance is currently paused. Renew any plan whenever you are ready to resume full access.",
    notes: "Calm win-back without false urgency.",
  },
  {
    key: "discover_community_features",
    kind: "reactivation",
    name: "Discover new community features",
    defaultChannel: "in_app",
    defaultSegment: "never_purchased",
    isTransactional: false,
    subject: "Follow verified trade journals in the Community feed",
    body: "See how fellow traders document entries, invalidations, and post-trade outcomes in the community feed.",
    notes: "Community discovery.",
  },
] as const;

export const ENGAGEMENT_TEMPLATES: readonly CampaignTemplateDef[] = [
  {
    key: "welcome_sequence",
    kind: "engagement",
    name: "Welcome sequence",
    defaultChannel: "email",
    defaultSegment: "newly_registered",
    isTransactional: true,
    subject: "Welcome to NjikoTrade — getting started",
    body: "Welcome {{handle}}! Configure your risk profile and timezone in Settings so every scan sizes to your account.",
    notes: "Essential onboarding transactional message.",
  },
  {
    key: "first_scan_guidance",
    kind: "engagement",
    name: "First-scan guidance",
    defaultChannel: "in_app",
    defaultSegment: "unused_free_scans",
    isTransactional: false,
    subject: "How to get the clearest AI chart read",
    body: "Use a clear candlestick screenshot showing recent highs/lows and visible timeframe for best results.",
    notes: "First-scan educational guidance.",
  },
  {
    key: "free_scan_reminders",
    kind: "engagement",
    name: "Free-scan reminders",
    defaultChannel: "push",
    defaultSegment: "unused_free_scans",
    isTransactional: false,
    subject: "Your free onboarding scans are ready",
    body: "Remember to test your setup checklist using your remaining free scans.",
    notes: "Respects marketing_opt_out and quiet hours.",
  },
  {
    key: "subscription_reminders",
    kind: "engagement",
    name: "Subscription reminders",
    defaultChannel: "email",
    defaultSegment: "expiring_subscribers",
    isTransactional: true,
    subject: "Your NjikoTrade subscription renews/expires soon",
    body: "Your current plan expires on {{subscription_expires_at}}. Manage or renew anytime in your Wallet.",
    notes: "Essential transactional billing/expiry notice.",
  },
  {
    key: "educational_recommendations",
    kind: "engagement",
    name: "Educational recommendations",
    defaultChannel: "in_app",
    defaultSegment: "completed_free_scans",
    isTransactional: false,
    subject: "Recommended Academy module: Post-trade review",
    body: "Reviewing settled wins and losses helps refine your personal edge over time.",
    notes: "Optional educational engagement.",
  },
  {
    key: "inactive_user_nudge",
    kind: "engagement",
    name: "Inactive-user",
    defaultChannel: "email",
    defaultSegment: "inactive_7d",
    isTransactional: false,
    subject: "Quick check-in from your trading journal",
    body: "Log recent trades or review your past R-multiples whenever your next session begins.",
    notes: "Respects frequency cap and opt-out.",
  },
  {
    key: "weekly_performance_summary",
    kind: "engagement",
    name: "Weekly performance summary foundation",
    defaultChannel: "email",
    defaultSegment: "active_subscribers",
    isTransactional: false,
    subject: "Your weekly journal summary (template foundation)",
    body: "Weekly summary foundation: settled trades, win/loss breakdown, and adherence notes from your logged journal.",
    notes: "Foundation only — requires verified user stats before any future send.",
  },
  {
    key: "monthly_activity_summary",
    kind: "engagement",
    name: "Monthly activity summary foundation",
    defaultChannel: "email",
    defaultSegment: "active_community",
    isTransactional: false,
    subject: "Your monthly NjikoTrade activity (template foundation)",
    body: "Monthly summary foundation: scans run, trades journaled, and community discussions participated in.",
    notes: "Foundation only.",
  },
  {
    key: "daily_market_briefing",
    kind: "engagement",
    name: "Daily market briefing foundation",
    defaultChannel: "in_app",
    defaultSegment: "active_subscribers",
    isTransactional: false,
    subject: "Daily market session checklist (template foundation)",
    body: "Session checklist foundation: review high-impact calendar events and your max daily drawdown rule before trading.",
    notes: "Foundation only — never fabricates live prices or market signals.",
  },
  {
    key: "csat_feedback",
    kind: "engagement",
    name: "CSAT/feedback",
    defaultChannel: "in_app",
    defaultSegment: "repeat_buyers",
    isTransactional: false,
    subject: "How is NjikoTrade working for your workflow?",
    body: "Share quick feedback on scan clarity, journaling speed, or features you want to see next.",
    notes: "Optional feedback collection.",
  },
] as const;

const FORBIDDEN_COPY_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /guaranteed\s+(profit|profits|return|returns|win|wins)/i, reason: "Guaranteed profit claims are prohibited." },
  { regex: /100%\s*(win|accurate|accuracy|sure)/i, reason: "100% win/accuracy claims are prohibited." },
  { regex: /risk[-\s]?free\s*(profit|return|trade|trading)/i, reason: "Risk-free trading claims are prohibited." },
  { regex: /(act\s+now\s+or\s+lose|expires\s+in\s+\d+\s*(sec|second|min|minute)|last\s+chance\s+ever)/i, reason: "Misleading urgency language is prohibited." },
  { regex: /(insider\s+signal|secret\s+institutional|guaranteed\s+pips)/i, reason: "Fabricated market data/signal claims are prohibited." },
];

/**
 * Pure guardrail: validates campaign subject & body against compliance rules.
 */
export function validateCampaignCopy(subject: string | null | undefined, body: string): {
  ok: boolean;
  violations: string[];
} {
  const combined = `${subject ?? ""}\n${body}`;
  const violations: string[] = [];
  for (const rule of FORBIDDEN_COPY_PATTERNS) {
    if (rule.regex.test(combined)) {
      violations.push(rule.reason);
    }
  }
  if (!body.trim()) {
    violations.push("Campaign body cannot be empty.");
  }
  return { ok: violations.length === 0, violations };
}

const REACTIVATION_SEGMENTS_NON_TRANSACTIONAL = new Set<string>([
  "never_scanned",
  "unused_free_scans",
  "partial_free_scans",
  "never_purchased",
  "expired_subscribers",
  "former_paying",
  "inactive_7d",
  "inactive_14d",
  "inactive_30d",
  "inactive_60d",
]);

const NON_TRANSACTIONAL_TEMPLATE_KEYS = new Set<string>([
  ...REACTIVATION_TEMPLATES.map((t) => t.key),
  "first_scan_guidance",
  "free_scan_reminders",
  "educational_recommendations",
  "inactive_user_nudge",
  "weekly_performance_summary",
  "monthly_activity_summary",
  "daily_market_briefing",
  "csat_feedback",
]);

export function isReactivationClassification(input: {
  kind: CampaignKind;
  segmentKey: CampaignAudienceKey;
  templateKey?: string | null;
}): boolean {
  if (input.kind === "reactivation") return true;
  if (REACTIVATION_SEGMENTS_NON_TRANSACTIONAL.has(input.segmentKey)) return true;
  if (input.templateKey && NON_TRANSACTIONAL_TEMPLATE_KEYS.has(input.templateKey)) return true;
  return false;
}

export function assertNotReactivationTransactional(input: {
  kind: CampaignKind;
  segmentKey: CampaignAudienceKey;
  templateKey?: string | null;
  isTransactional: boolean;
}): void {
  if (input.isTransactional && isReactivationClassification(input)) {
    throw new Error(
      "Customer reactivation messages cannot be classified as essential transactional notices.",
    );
  }
}

function getLocalHourForTimezone(nowMs: number, tz?: string | null): number {
  const cleanTz = (tz ?? "").trim();
  if (cleanTz) {
    try {
      const hourStr = new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        hour12: false,
        timeZone: cleanTz,
      }).format(new Date(nowMs));
      const parsed = Number(hourStr);
      if (Number.isFinite(parsed)) return parsed % 24;
    } catch {
      // Invalid timezone string: fall back to UTC
    }
  }
  return new Date(nowMs).getUTCHours();
}

export type EligibilityCheckInput = {
  isTransactional: boolean;
  isAdmin?: boolean;
  channel: CampaignChannel;
  marketingOptOut: boolean;
  marketingEmailUnsubscribed?: boolean;
  marketingPushOptIn?: boolean;
  marketingPushUnsubscribed?: boolean;
  officialMuted?: boolean;
  isBlockedByRecipient?: boolean;
  suppressedRecipient?: boolean;
  notificationsEnabled: boolean;
  hasActivePushSubscription?: boolean;
  hasExplicitEmailOptIn?: boolean;
  lastDeliveredAtMs: number | null;
  frequencyCapHours: number;
  quietHoursStart: number;
  quietHoursEnd: number;
  userLocalHour: number;
  existingIdempotencyKeys: Set<string>;
  idempotencyKey: string;
  nowMs?: number;
};

/**
 * Pure guardrail: evaluates whether a single delivery is eligible or must be skipped.
 *
 * Positive channel consent is required for non-transactional marketing:
 * - push: active push endpoint, notifications enabled, non-unsubscribed, explicit `marketing_push_opt_in === true`
 * - email: explicit opt-in (`profiles.marketing_email_opt_in_at` non-null) and not unsubscribed/suppressed
 * - absence of `marketing_opt_out` alone is NEVER sufficient for email or push marketing.
 */
export function checkDeliveryEligibility(input: EligibilityCheckInput): {
  eligible: boolean;
  skipReason: string | null;
} {
  if (input.existingIdempotencyKeys.has(input.idempotencyKey)) {
    return { eligible: false, skipReason: "duplicate_idempotency" };
  }
  if (input.suppressedRecipient) {
    return { eligible: false, skipReason: "suppressed_recipient" };
  }
  if (input.isBlockedByRecipient) {
    return { eligible: false, skipReason: "blocked_official" };
  }
  if (!input.isTransactional && input.isAdmin) {
    return { eligible: false, skipReason: "admin_excluded" };
  }
  if (!input.isTransactional && input.marketingOptOut) {
    return { eligible: false, skipReason: "marketing_opt_out" };
  }
  if (!input.isTransactional && input.channel === "official_dm" && input.officialMuted) {
    return { eligible: false, skipReason: "official_muted" };
  }
  if (!input.isTransactional) {
    if (input.channel === "email") {
      if (input.marketingEmailUnsubscribed) {
        return { eligible: false, skipReason: "email_unsubscribed" };
      }
      if (!input.hasExplicitEmailOptIn) {
        return { eligible: false, skipReason: "missing_email_opt_in" };
      }
    }
    if (input.channel === "push") {
      if (input.marketingPushUnsubscribed) {
        return { eligible: false, skipReason: "push_unsubscribed" };
      }
      if (!input.hasActivePushSubscription) {
        return { eligible: false, skipReason: "no_active_push_subscription" };
      }
      if (!input.notificationsEnabled) {
        return { eligible: false, skipReason: "notifications_disabled" };
      }
      if (input.marketingPushOptIn !== true) {
        return { eligible: false, skipReason: "missing_push_opt_in" };
      }
    }
    if (input.channel === "in_app" && !input.notificationsEnabled) {
      return { eligible: false, skipReason: "notifications_disabled" };
    }
  }
  const nowMs = input.nowMs ?? Date.now();
  if (input.lastDeliveredAtMs !== null && input.frequencyCapHours > 0) {
    const capMs = input.frequencyCapHours * 3_600_000;
    if (nowMs - input.lastDeliveredAtMs < capMs) {
      return { eligible: false, skipReason: "frequency_cap" };
    }
  }
  if (!input.isTransactional) {
    const h = ((input.userLocalHour % 24) + 24) % 24;
    const start = input.quietHoursStart;
    const end = input.quietHoursEnd;
    const inQuiet = start > end ? h >= start || h < end : h >= start && h < end;
    if (inQuiet) {
      return { eligible: false, skipReason: "quiet_hours" };
    }
  }
  return { eligible: true, skipReason: null };
}

export function planBoundedCampaignBatch<T>(
  eligibleItems: readonly T[],
  batchSize = 50,
): T[][] {
  const safeBatch = Math.max(1, Math.min(200, Math.trunc(batchSize) || 50));
  const batches: T[][] = [];
  for (let i = 0; i < eligibleItems.length; i += safeBatch) {
    batches.push(eligibleItems.slice(i, i + safeBatch));
  }
  return batches;
}

export function classifyCampaignDeliveryFailure(input: {
  errorMessage: string;
  attemptCount: number;
  maxRetries?: number;
  nowMs?: number;
}): {
  retryable: boolean;
  suppressRecipient: boolean;
  nextRetryAt: string | null;
  reason: string;
} {
  const msg = (input.errorMessage || "").toLowerCase();
  const maxRetries = Math.max(0, Math.min(5, input.maxRetries ?? 2));
  const nowMs = input.nowMs ?? Date.now();

  if (/bounce|complaint|unsubscribe|410|gone|invalid.*(token|email)|unregistered/.test(msg)) {
    return {
      retryable: false,
      suppressRecipient: true,
      nextRetryAt: null,
      reason: "permanent_suppression",
    };
  }

  const isTransient = /429|5\d\d|timeout|network|rate\s*limit|econnreset/.test(msg);
  if (isTransient && input.attemptCount < maxRetries) {
    const backoffMinutes = Math.min(60, 5 * Math.pow(2, input.attemptCount));
    return {
      retryable: true,
      suppressRecipient: false,
      nextRetryAt: new Date(nowMs + backoffMinutes * 60 * 1000).toISOString(),
      reason: "transient_retry_scheduled",
    };
  }

  return {
    retryable: false,
    suppressRecipient: false,
    nextRetryAt: null,
    reason: isTransient ? "max_retries_exhausted" : "non_retryable_error",
  };
}

export function buildUtmCampaignUrl(input: {
  baseUrl: string;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
}): string {
  const url = new URL(input.baseUrl);
  if (input.utmSource?.trim()) url.searchParams.set("utm_source", input.utmSource.trim());
  if (input.utmMedium?.trim()) url.searchParams.set("utm_medium", input.utmMedium.trim());
  if (input.utmCampaign?.trim()) url.searchParams.set("utm_campaign", input.utmCampaign.trim());
  return url.toString();
}

// ---------------------------------------------------------------------------
// Workstream I: Pure Referral & Affiliate Fraud / Ledger Helpers
// ---------------------------------------------------------------------------

export type ReferralAnalysisRow = {
  id: string;
  referrer_id: string;
  referred_user_id: string;
  status: string;
  referrer_reward: number;
  referred_reward: number;
  created_at: string;
  paid_at: string | null;
};

export type ReferralFlagSummary = {
  isSelfReferral: boolean;
  isDuplicateReward: boolean;
  flags: string[];
};

export function analyzeReferralFlags(rows: ReferralAnalysisRow[]): {
  flagsById: Map<string, ReferralFlagSummary>;
  paidCount: number;
  selfReferralCount: number;
  duplicateRewardCount: number;
  conversionRatePct: number | null;
} {
  const paidByReferred = new Map<string, number>();
  for (const r of rows) {
    if (r.status === "paid" || r.paid_at) {
      paidByReferred.set(r.referred_user_id, (paidByReferred.get(r.referred_user_id) ?? 0) + 1);
    }
  }

  const flagsById = new Map<string, ReferralFlagSummary>();
  let paidCount = 0;
  let selfReferralCount = 0;
  let duplicateRewardCount = 0;

  for (const r of rows) {
    const flags: string[] = [];
    const isSelf = r.referrer_id === r.referred_user_id;
    const isDup = (paidByReferred.get(r.referred_user_id) ?? 0) > 1;
    if (isSelf) {
      flags.push("self_referral");
      selfReferralCount += 1;
    }
    if (isDup) {
      flags.push("duplicate_reward");
      duplicateRewardCount += 1;
    }
    if (r.status === "paid" || r.paid_at) paidCount += 1;
    flagsById.set(r.id, { isSelfReferral: isSelf, isDuplicateReward: isDup, flags });
  }

  return {
    flagsById,
    paidCount,
    selfReferralCount,
    duplicateRewardCount,
    conversionRatePct: rows.length > 0 ? round1((paidCount / rows.length) * 100) : null,
  };
}

// ---------------------------------------------------------------------------
// Server Data Loaders & Mutations
// ---------------------------------------------------------------------------

async function loadRetentionDataset(): Promise<ComputeRetentionInput> {
  const [profilesRes, rolesRes, scansRes, tradesRes, commentsRes, paymentsRes] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabaseAdmin as any)
      .from("profiles")
      .select(
        "id,handle,display_name,created_at,timezone,free_scans_remaining,onboarding_free_scans_granted,onboarding_free_scans_used,subscription_plan,subscription_expires_at,subscription_notifications,auto_scan_reminders,community_outcome_reminders,marketing_opt_out,marketing_email_opt_in_at,marketing_email_unsubscribed,marketing_push_opt_in,marketing_push_unsubscribed,referred_by,is_official",
      )
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(10000),
    supabaseAdmin.from("user_roles").select("user_id,role").eq("role", "admin"),
    supabaseAdmin.from("scan_jobs").select("user_id,created_at,status").limit(20000),
    supabaseAdmin.from("trades").select("user_id,created_at,source,shared").limit(20000),
    supabaseAdmin.from("trade_comments").select("user_id,created_at").limit(20000),
    supabaseAdmin
      .from("payment_intents")
      .select("id,user_id,amount,currency,kind,plan_id,status,confirmed_at,created_at")
      .limit(15000),
  ]);

  if (profilesRes.error) throw profilesRes.error;
  if (rolesRes.error) throw rolesRes.error;
  if (scansRes.error) throw scansRes.error;
  if (tradesRes.error) throw tradesRes.error;
  if (commentsRes.error) throw commentsRes.error;
  if (paymentsRes.error) throw paymentsRes.error;

  const adminUserIds = new Set<string>((rolesRes.data ?? []).map((r) => r.user_id));
  const communitySharedUserIds = new Set<string>(
    (tradesRes.data ?? []).filter((t) => Boolean(t.shared)).map((t) => t.user_id),
  );

  return {
    profiles: (profilesRes.data ?? []) as RetentionProfileRow[],
    adminUserIds,
    scanEvents: (scansRes.data ?? []).map((s) => ({ user_id: s.user_id, created_at: s.created_at })),
    tradeEvents: (tradesRes.data ?? []).map((t) => ({
      user_id: t.user_id,
      created_at: t.created_at,
      source: t.source,
    })),
    commentEvents: (commentsRes.data ?? []).map((c) => ({ user_id: c.user_id, created_at: c.created_at })),
    communitySharedUserIds,
    payments: (paymentsRes.data ?? []) as RetentionPaymentRow[],
  };
}

export async function getRetentionOverviewServer(
  actorUserId: string,
  stepUp?: StepUpContext,
): Promise<RetentionOverviewResult> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "retention.overview.read",
    resourceType: "retention_center",
  });

  const dataset = await loadRetentionDataset();
  const activity = computeActivityMetrics(dataset);
  const retention = computeRetentionAndChurn(dataset);
  const { summaries } = evaluateUserSegments(dataset);

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "retention.overview.read",
    resourceType: "retention_center",
    outcome: "success",
    metadata: { totalRegistered: activity.totalRegistered, mau: activity.mau },
  });

  return {
    generatedAt: new Date().toISOString(),
    activity,
    retention,
    segments: summaries,
  };
}

export async function getRetentionSegmentPreviewServer(
  actorUserId: string,
  input: { segmentKey: RetentionSegmentKey; page?: number; pageSize?: number },
  stepUp?: StepUpContext,
): Promise<{
  segment: SegmentSummary;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  rows: SegmentPreviewUser[];
}> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "retention.segment.preview",
    resourceType: "retention_segment",
    resourceId: input.segmentKey,
  });

  const dataset = await loadRetentionDataset();
  const { summaries, membersBySegment } = evaluateUserSegments(dataset);
  const segment = summaries.find((s) => s.key === input.segmentKey)!;
  const allRows = membersBySegment[input.segmentKey] ?? [];
  const pageSize = Math.min(50, Math.max(1, input.pageSize ?? 15));
  const total = allRows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, input.page ?? 1));
  const start = (page - 1) * pageSize;

  return {
    segment,
    page,
    pageSize,
    total,
    totalPages,
    rows: allRows.slice(start, start + pageSize),
  };
}

// ---------------------------------------------------------------------------
// Workstream G & H Server Actions (Draft / Test-mode / Foundation Only)
// ---------------------------------------------------------------------------

export async function loadRetentionDatasetPublic(): Promise<ComputeRetentionInput> {
  return loadRetentionDataset();
}

export type AdminCampaignRow = {
  id: string;
  kind: CampaignKind;
  template_key: string;
  name: string;
  channel: CampaignChannel;
  segment_key: CampaignAudienceKey;
  subject: string | null;
  body: string;
  status: CampaignStatus;
  is_transactional: boolean;
  test_mode: boolean;
  scheduled_for: string | null;
  frequency_cap_hours: number;
  quiet_hours_start: number;
  quiet_hours_end: number;
  estimated_audience: number;
  created_at: string;
  updated_at: string;
};

export type AdminCampaignDeliveryRow = {
  id: string;
  campaign_id: string | null;
  user_id: string | null;
  channel: string;
  status: "queued" | "sent" | "skipped" | "failed" | "cancelled";
  skip_reason: string | null;
  idempotency_key: string | null;
  error_detail: string | null;
  thread_id?: string | null;
  message_id?: string | null;
  read_at?: string | null;
  replied_at?: string | null;
  created_at: string;
  sent_at: string | null;
};

export async function listCampaignsAdminServer(
  actorUserId: string,
  stepUp?: StepUpContext,
): Promise<{
  campaigns: AdminCampaignRow[];
  deliveries: AdminCampaignDeliveryRow[];
  reactivationTemplates: readonly CampaignTemplateDef[];
  engagementTemplates: readonly CampaignTemplateDef[];
}> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "campaigns.list",
    resourceType: "admin_campaigns",
  });

  const [campRes, delivRes] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabaseAdmin as any)
      .from("admin_campaigns")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabaseAdmin as any)
      .from("admin_campaign_deliveries")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  if (campRes.error) throw campRes.error;
  if (delivRes.error) throw delivRes.error;

  return {
    campaigns: (campRes.data ?? []) as AdminCampaignRow[],
    deliveries: (delivRes.data ?? []) as AdminCampaignDeliveryRow[],
    reactivationTemplates: REACTIVATION_TEMPLATES,
    engagementTemplates: ENGAGEMENT_TEMPLATES,
  };
}

export async function saveCampaignDraftServer(
  actorUserId: string,
  input: {
    id?: string;
    kind: CampaignKind;
    templateKey: string;
    name: string;
    channel: CampaignChannel;
    segmentKey: CampaignAudienceKey;
    subject?: string | null;
    body: string;
    status: CampaignStatus;
    isTransactional: boolean;
    testMode?: boolean;
    scheduledFor?: string | null;
    frequencyCapHours: number;
    quietHoursStart: number;
    quietHoursEnd: number;
  },
  stepUp?: StepUpContext,
): Promise<AdminCampaignRow> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "campaigns.save_draft",
    resourceType: "admin_campaigns",
    resourceId: input.id ?? null,
  });

  if (input.testMode === false) {
    throw new Error(
      "Campaigns are locked to test_mode=true (draft/dry-run only). Disabling test_mode is prohibited in this release.",
    );
  }
  if (input.status === "scheduled") {
    throw new Error(
      "Activating live delivery schedules is disabled in this release; keep campaigns in draft or paused test_mode.",
    );
  }

  const copyCheck = validateCampaignCopy(input.subject, input.body);
  if (!copyCheck.ok) {
    throw new Error(`Campaign copy policy violation: ${copyCheck.violations.join(" ")}`);
  }
  assertNotReactivationTransactional({
    kind: input.kind,
    segmentKey: input.segmentKey,
    templateKey: input.templateKey,
    isTransactional: input.isTransactional,
  });

  const dataset = await loadRetentionDataset();
  const nonAdminCount = dataset.profiles.filter(
    (p) =>
      !(dataset.adminUserIds?.has(p.id) ?? false) &&
      !(p as { is_official?: boolean }).is_official &&
      p.id !== "00000000-0000-4000-8000-000000000001",
  ).length;
  const { summaries } = evaluateUserSegments(dataset);
  const estimatedAudience =
    input.segmentKey === "all_eligible"
      ? nonAdminCount
      : (summaries.find((s) => s.key === input.segmentKey)?.count ?? 0);

  // CRITICAL: test_mode is always enforced true in foundation mode; never activates live sends
  const payload = {
    kind: input.kind,
    template_key: input.templateKey,
    name: input.name.trim(),
    channel: input.channel,
    segment_key: input.segmentKey,
    subject: input.subject?.trim() || null,
    body: input.body.trim(),
    status: input.status,
    is_transactional: input.isTransactional,
    test_mode: true,
    scheduled_for: null,
    frequency_cap_hours: input.frequencyCapHours,
    quiet_hours_start: input.quietHoursStart,
    quiet_hours_end: input.quietHoursEnd,
    estimated_audience: estimatedAudience,
    updated_by: actorUserId,
    updated_at: new Date().toISOString(),
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const table = (supabaseAdmin as any).from("admin_campaigns");
  const res = input.id
    ? await table.update(payload).eq("id", input.id).select("*").single()
    : await table.insert({ ...payload, created_by: actorUserId }).select("*").single();

  if (res.error) throw res.error;

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "campaigns.save_draft",
    resourceType: "admin_campaigns",
    resourceId: res.data.id,
    outcome: "success",
    metadata: {
      kind: input.kind,
      templateKey: input.templateKey,
      status: input.status,
      testMode: true,
      estimatedAudience,
    },
  });

  return res.data as AdminCampaignRow;
}

export async function evaluateCampaignAudienceServer(
  input: {
    campaignId?: string;
    segmentKey: CampaignAudienceKey;
    channel: CampaignChannel;
    isTransactional: boolean;
    frequencyCapHours: number;
    quietHoursStart: number;
    quietHoursEnd: number;
  },
): Promise<{
  totalMatched: number;
  eligibleCount: number;
  skippedCount: number;
  alreadyDeliveredCount: number;
  skipReasons: Record<string, number>;
  sample: Array<{ userId: string; handle: string; eligible: boolean; skipReason: string | null }>;
  eligibleUserIds: string[];
}> {
  const dataset = await loadRetentionDataset();
  const { membersBySegment } = evaluateUserSegments(dataset);
  const members: SegmentPreviewUser[] =
    input.segmentKey === "all_eligible"
      ? dataset.profiles
          .filter(
            (p) =>
              !(dataset.adminUserIds?.has(p.id) ?? false) &&
              !(p as { is_official?: boolean }).is_official &&
              p.id !== "00000000-0000-4000-8000-000000000001",
          )
          .map((p) => ({
            userId: p.id,
            handle: p.handle ?? "unknown",
            displayName: p.display_name ?? null,
            createdAt: p.created_at,
            lastActivityAt: null,
            freeScansRemaining: p.free_scans_remaining ?? 0,
            subscriptionPlan: p.subscription_plan ?? null,
            subscriptionExpiresAt: p.subscription_expires_at ?? null,
            confirmedPayments: 0,
            marketingOptOut: Boolean(p.marketing_opt_out),
          }))
      : (membersBySegment[input.segmentKey] ?? []);
  const profileMap = new Map(dataset.profiles.map((p) => [p.id, p]));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [delivRes, pushSubsRes, nativePushRes, officialPrivacyRes, officialBlocksRes] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabaseAdmin as any)
      .from("admin_campaign_deliveries")
      .select("campaign_id,user_id,channel,idempotency_key,created_at,status")
      .order("created_at", { ascending: false })
      .limit(10000),
    supabaseAdmin
      .from("push_subscriptions")
      .select("user_id,failure_count")
      .limit(20000),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabaseAdmin as any)
      .from("native_push_devices")
      .select("user_id")
      .eq("is_active", true)
      .eq("notifications_enabled", true)
      .limit(20000),
    input.channel === "official_dm"
      ? (supabaseAdmin as any)
          .from("dm_privacy_settings")
          .select("user_id,official_announcements_muted")
          .limit(20000)
      : Promise.resolve({ data: [], error: null }),
    input.channel === "official_dm"
      ? (supabaseAdmin as any)
          .from("dm_blocks")
          .select("blocker_id,blocked_id")
          .or("blocker_id.eq.00000000-0000-4000-8000-000000000001,blocked_id.eq.00000000-0000-4000-8000-000000000001")
          .limit(5000)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (delivRes.error) throw delivRes.error;
  if (pushSubsRes.error) throw pushSubsRes.error;
  if (nativePushRes.error) throw nativePushRes.error;
  if (officialPrivacyRes.error) throw officialPrivacyRes.error;
  if (officialBlocksRes.error) throw officialBlocksRes.error;

  const officialMutedUsers = new Set<string>(
    (officialPrivacyRes.data ?? [])
      .filter((r: { user_id?: string; official_announcements_muted?: boolean }) =>
        Boolean(r.user_id && r.official_announcements_muted),
      )
      .map((r: { user_id: string }) => r.user_id),
  );
  const officialBlockedUsers = new Set<string>();
  for (const b of (officialBlocksRes.data ?? []) as Array<{ blocker_id?: string; blocked_id?: string }>) {
    if (b.blocker_id && b.blocker_id !== "00000000-0000-4000-8000-000000000001") {
      officialBlockedUsers.add(b.blocker_id);
    }
    if (b.blocked_id && b.blocked_id !== "00000000-0000-4000-8000-000000000001") {
      officialBlockedUsers.add(b.blocked_id);
    }
  }

  const activePushUsers = new Set<string>([
    ...(pushSubsRes.data ?? [])
      .filter((r: { user_id?: string | null; failure_count?: number | null }) =>
        Boolean(r.user_id) && Number(r.failure_count ?? 0) < 5,
      )
      .map((r: { user_id: string }) => r.user_id),
    ...(nativePushRes.data ?? [])
      .map((r: { user_id?: string | null }) => r.user_id)
      .filter((id: string | null | undefined): id is string => Boolean(id)),
  ]);
  const existingKeys = new Set<string>(
    (delivRes.data ?? []).map((d: AdminCampaignDeliveryRow) => d.idempotency_key).filter(Boolean),
  );
  const processedCampaignUsers = new Set<string>();
  const lastByUser = new Map<string, number>();
  for (const d of (delivRes.data ?? []) as Array<
    AdminCampaignDeliveryRow & { campaign_id?: string | null; channel?: string }
  >) {
    if (!d.user_id) continue;
    if (input.campaignId && d.campaign_id === input.campaignId) {
      processedCampaignUsers.add(d.user_id);
      continue;
    }
    if (input.channel === "official_dm") {
      if (d.channel !== "official_dm" || d.status !== "sent") continue;
    } else if (d.status === "skipped" || d.status === "cancelled") {
      continue;
    }
    const ms = Date.parse(d.created_at);
    if (Number.isFinite(ms) && (!lastByUser.has(d.user_id) || ms > lastByUser.get(d.user_id)!)) {
      lastByUser.set(d.user_id, ms);
    }
  }

  const nowMs = Date.now();
  const windowKey = new Date(nowMs).toISOString().slice(0, 10);
  const skipReasons: Record<string, number> = {};
  let eligibleCount = 0;
  let skippedCount = 0;
  let alreadyDeliveredCount = 0;

  const sample: Array<{ userId: string; handle: string; eligible: boolean; skipReason: string | null }> = [];
  const eligibleUserIds: string[] = [];

  for (const m of members) {
    const p = profileMap.get(m.userId);
    const notifEnabled = Boolean(p?.subscription_notifications || p?.auto_scan_reminders || p?.community_outcome_reminders);
    const idempotencyKey =
      input.channel === "official_dm" && input.campaignId
        ? `official:${input.campaignId}:${m.userId}`
        : `${input.campaignId ?? "preview"}:${m.userId}:${windowKey}`;
    if (processedCampaignUsers.has(m.userId)) {
      existingKeys.add(idempotencyKey);
      alreadyDeliveredCount += 1;
    }
    const res = checkDeliveryEligibility({
      isTransactional: input.isTransactional,
      isAdmin: dataset.adminUserIds?.has(m.userId) ?? false,
      channel: input.channel,
      marketingOptOut: m.marketingOptOut,
      marketingEmailUnsubscribed: Boolean(p?.marketing_email_unsubscribed),
      marketingPushOptIn: Boolean(p?.marketing_push_opt_in),
      marketingPushUnsubscribed: Boolean(p?.marketing_push_unsubscribed),
      officialMuted: officialMutedUsers.has(m.userId),
      isBlockedByRecipient: officialBlockedUsers.has(m.userId),
      notificationsEnabled: notifEnabled,
      hasActivePushSubscription: activePushUsers.has(m.userId),
      hasExplicitEmailOptIn: Boolean(p?.marketing_email_opt_in_at),
      lastDeliveredAtMs: lastByUser.get(m.userId) ?? null,
      frequencyCapHours: input.frequencyCapHours,
      quietHoursStart: input.quietHoursStart,
      quietHoursEnd: input.quietHoursEnd,
      userLocalHour: getLocalHourForTimezone(nowMs, (p as { timezone?: string | null } | undefined)?.timezone),
      existingIdempotencyKeys: existingKeys,
      idempotencyKey,
      nowMs,
    });

    if (res.eligible) {
      eligibleCount += 1;
      eligibleUserIds.push(m.userId);
    } else {
      skippedCount += 1;
      const reason = res.skipReason ?? "unknown";
      skipReasons[reason] = (skipReasons[reason] ?? 0) + 1;
    }

    if (sample.length < 15) {
      sample.push({
        userId: m.userId,
        handle: m.handle,
        eligible: res.eligible,
        skipReason: res.skipReason,
      });
    }
  }

  return {
    totalMatched: members.length,
    eligibleCount,
    skippedCount,
    alreadyDeliveredCount,
    skipReasons,
    sample,
    eligibleUserIds,
  };
}

export async function previewCampaignAudienceServer(
  actorUserId: string,
  input: {
    campaignId?: string;
    segmentKey: CampaignAudienceKey;
    channel: CampaignChannel;
    isTransactional: boolean;
    frequencyCapHours: number;
    quietHoursStart: number;
    quietHoursEnd: number;
  },
  stepUp?: StepUpContext,
): Promise<{
  totalMatched: number;
  eligibleCount: number;
  skippedCount: number;
  alreadyDeliveredCount: number;
  skipReasons: Record<string, number>;
  sample: Array<{ userId: string; handle: string; eligible: boolean; skipReason: string | null }>;
}> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "campaigns.preview_audience",
    resourceType: "admin_campaigns",
    resourceId: input.campaignId ?? null,
  });

  const { eligibleUserIds: _omit, ...summary } = await evaluateCampaignAudienceServer(input);
  return summary;
}

export async function simulateTestDeliveryServer(
  actorUserId: string,
  campaignId: string,
  stepUp?: StepUpContext,
): Promise<{ created: number; skipped: number }> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "campaigns.simulate_test_delivery",
    resourceType: "admin_campaigns",
    resourceId: campaignId,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const campRes = await (supabaseAdmin as any).from("admin_campaigns").select("*").eq("id", campaignId).single();
  if (campRes.error) throw campRes.error;
  const campaign = campRes.data as AdminCampaignRow;

  if (campaign.status === "cancelled") {
    throw new Error("Cannot run test-mode simulation on a cancelled campaign.");
  }

  const preview = await previewCampaignAudienceServer(
    actorUserId,
    {
      campaignId: campaign.id,
      segmentKey: campaign.segment_key,
      channel: campaign.channel,
      isTransactional: campaign.is_transactional,
      frequencyCapHours: campaign.frequency_cap_hours,
      quietHoursStart: campaign.quiet_hours_start,
      quietHoursEnd: campaign.quiet_hours_end,
    },
    stepUp,
  );

  const windowKey = new Date().toISOString().slice(0, 10);
  const rowsToInsert = preview.sample.slice(0, 5).map((s) => ({
    campaign_id: campaign.id,
    user_id: s.userId,
    channel: campaign.channel,
    status: s.eligible ? "queued" : "skipped",
    skip_reason: s.eligible ? "test_mode_simulation_only" : s.skipReason,
    idempotency_key: `test:${campaign.id}:${s.userId}:${windowKey}`,
    error_detail: null,
  }));

  if (rowsToInsert.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const insRes = await (supabaseAdmin as any)
      .from("admin_campaign_deliveries")
      .upsert(rowsToInsert, { onConflict: "idempotency_key", ignoreDuplicates: true });
    if (insRes.error) throw insRes.error;
  }

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "campaigns.simulate_test_delivery",
    resourceType: "admin_campaigns",
    resourceId: campaign.id,
    outcome: "success",
    metadata: { simulatedCount: rowsToInsert.length, testMode: true },
  });

  return {
    created: rowsToInsert.filter((r) => r.status === "queued").length,
    skipped: rowsToInsert.filter((r) => r.status === "skipped").length,
  };
}

export async function cancelCampaignAdminServer(
  actorUserId: string,
  campaignId: string,
  stepUp?: StepUpContext,
): Promise<void> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "campaigns.cancel",
    resourceType: "admin_campaigns",
    resourceId: campaignId,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updCamp = await (supabaseAdmin as any)
    .from("admin_campaigns")
    .update({ status: "cancelled", updated_by: actorUserId, updated_at: new Date().toISOString() })
    .eq("id", campaignId);
  if (updCamp.error) throw updCamp.error;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updDeliv = await (supabaseAdmin as any)
    .from("admin_campaign_deliveries")
    .update({ status: "cancelled", skip_reason: "campaign_cancelled" })
    .eq("campaign_id", campaignId)
    .eq("status", "queued");
  if (updDeliv.error) throw updDeliv.error;

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "campaigns.cancel",
    resourceType: "admin_campaigns",
    resourceId: campaignId,
    outcome: "success",
  });
}

export async function approveCampaignDraftServer(
  actorUserId: string,
  input: {
    campaignId: string;
    approvalStatus: "approved" | "rejected";
    batchSize?: number;
    maxRetries?: number;
  },
  stepUp?: StepUpContext,
): Promise<{ ok: true; approvalStatus: "approved" | "rejected"; testModeLocked: true }> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "campaigns.approve_foundation",
    resourceType: "admin_campaigns",
    resourceId: input.campaignId,
  });

  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = {
    approval_status: input.approvalStatus,
    approved_by: input.approvalStatus === "approved" ? actorUserId : null,
    approved_at: input.approvalStatus === "approved" ? nowIso : null,
    test_mode: true, // CRITICAL: live sends stay disabled until explicit production authorization
    scheduled_for: null,
    updated_by: actorUserId,
    updated_at: nowIso,
  };
  if (typeof input.batchSize === "number") {
    patch.batch_size = Math.max(1, Math.min(200, Math.trunc(input.batchSize)));
  }
  if (typeof input.maxRetries === "number") {
    patch.max_retries = Math.max(0, Math.min(5, Math.trunc(input.maxRetries)));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updRes = await (supabaseAdmin as any)
    .from("admin_campaigns")
    .update(patch)
    .eq("id", input.campaignId);

  if (updRes.error) {
    throw new Error(updRes.error.message);
  }

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "campaigns.approve_foundation",
    resourceType: "admin_campaigns",
    resourceId: input.campaignId,
    outcome: "success",
    metadata: { approvalStatus: input.approvalStatus, testModeLocked: true },
  });

  return { ok: true, approvalStatus: input.approvalStatus, testModeLocked: true };
}

// ---------------------------------------------------------------------------
// Workstream I: Referral & Affiliate Center
// ---------------------------------------------------------------------------

export type ReferralProgramSettingsRow = {
  referrer_reward: number;
  referred_reward: number;
  proposed_affiliate_commission_pct: number;
  affiliate_rules_active: boolean;
  updated_at: string;
};

export type ReferralLedgerItem = {
  id: string;
  code: string;
  referrerId: string;
  referrerHandle: string;
  referredUserId: string;
  referredHandle: string;
  attributionSource: string | null;
  status: string;
  qualifiedFirstScan: boolean;
  firstPurchaseConfirmed: boolean;
  referrerReward: number;
  referredReward: number;
  createdAt: string;
  paidAt: string | null;
  flags: string[];
};

export type AffiliateProfileRow = {
  id: string;
  user_id: string | null;
  affiliate_code: string;
  display_name: string;
  status: "draft" | "active" | "paused";
  proposed_commission_pct: number;
  commission_active: boolean;
  notes: string | null;
  created_at: string;
  campaignLink: string;
};

export type AffiliateCommissionRow = {
  id: string;
  affiliate_id: string;
  affiliate_code?: string;
  referred_user_id: string;
  payment_intent_id: string | null;
  basis_amount_ngn: number;
  commission_pct: number;
  commission_amount_ngn: number;
  status: "pending_review" | "approved" | "rejected" | "void";
  idempotency_key: string;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
  fraudFlags: string[];
};

export async function getReferralAffiliateOverviewServer(
  actorUserId: string,
  input: { page?: number; pageSize?: number },
  stepUp?: StepUpContext,
): Promise<{
  settings: ReferralProgramSettingsRow;
  summary: {
    totalReferrals: number;
    paidReferrals: number;
    payingCustomerReferrals?: number;
    payingConversionRatePct?: number | null;
    conversionRatePct: number | null;
    selfReferralCount: number;
    duplicateRewardCount: number;
  };
  ledger: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    rows: ReferralLedgerItem[];
  };
  affiliates: AffiliateProfileRow[];
  commissions: AffiliateCommissionRow[];
}> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "referrals.overview.read",
    resourceType: "referral_affiliate_center",
  });

  const [settingsRes, referralsRes, profilesRes, scansRes, paymentsRes, attrRes, affiliatesRes, commissionsRes] =
    await Promise.all([
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabaseAdmin as any).from("referral_program_settings").select("*").eq("id", true).maybeSingle(),
      supabaseAdmin.from("referrals").select("*").order("created_at", { ascending: false }).limit(5000),
      supabaseAdmin.from("profiles").select("id,handle").limit(10000),
      supabaseAdmin.from("scan_jobs").select("user_id").in("status", ["done", "succeeded", "completed"]).limit(15000),
      supabaseAdmin.from("payment_intents").select("user_id").eq("status", "confirmed").limit(15000),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabaseAdmin as any).from("user_acquisition_attribution").select("user_id,utm_source,utm_campaign").limit(10000),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabaseAdmin as any).from("affiliate_profiles").select("*").order("created_at", { ascending: false }).limit(200),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabaseAdmin as any)
        .from("affiliate_commissions")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(200),
    ]);

  if (referralsRes.error) throw referralsRes.error;
  if (profilesRes.error) throw profilesRes.error;
  if (scansRes.error) throw scansRes.error;
  if (paymentsRes.error) throw paymentsRes.error;
  if (affiliatesRes.error) throw affiliatesRes.error;
  if (commissionsRes.error) throw commissionsRes.error;

  const settings: ReferralProgramSettingsRow = settingsRes.data ?? {
    referrer_reward: REFERRER_REWARD,
    referred_reward: REFERRED_REWARD,
    proposed_affiliate_commission_pct: 10,
    affiliate_rules_active: false,
    updated_at: new Date().toISOString(),
  };

  const allRefs = (referralsRes.data ?? []) as ReferralAnalysisRow[];
  const analysis = analyzeReferralFlags(allRefs);
  const handleById = new Map((profilesRes.data ?? []).map((p) => [p.id, p.handle]));
  const scannedUsers = new Set((scansRes.data ?? []).map((s) => s.user_id));
  const paidUsers = new Set((paymentsRes.data ?? []).map((p) => p.user_id));
  const attrByUser = new Map<string, string | null>(
    ((attrRes.data ?? []) as Array<{ user_id: string; utm_source: string | null; utm_campaign: string | null }>).map(
      (a) => [a.user_id, [a.utm_source, a.utm_campaign].filter(Boolean).join("/") || null],
    ),
  );

  const pageSize = Math.min(50, Math.max(1, input.pageSize ?? 20));
  const total = allRefs.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, input.page ?? 1));
  const slice = allRefs.slice((page - 1) * pageSize, page * pageSize);

  const ledgerRows: ReferralLedgerItem[] = slice.map((r) => {
    const referrerHandle = handleById.get(r.referrer_id) ?? "unknown";
    const referredHandle = handleById.get(r.referred_user_id) ?? "unknown";
    const flagInfo = analysis.flagsById.get(r.id);
    return {
      id: r.id,
      code: referrerHandle,
      referrerId: r.referrer_id,
      referrerHandle,
      referredUserId: r.referred_user_id,
      referredHandle,
      attributionSource: attrByUser.get(r.referred_user_id) ?? null,
      status: r.status,
      qualifiedFirstScan: scannedUsers.has(r.referred_user_id),
      firstPurchaseConfirmed: paidUsers.has(r.referred_user_id),
      referrerReward: r.referrer_reward,
      referredReward: r.referred_reward,
      createdAt: r.created_at,
      paidAt: r.paid_at,
      flags: flagInfo?.flags ?? [],
    };
  });

  const affiliates: AffiliateProfileRow[] = (affiliatesRes.data ?? []).map((a: AffiliateProfileRow) => ({
    ...a,
    campaignLink: `https://njikotrade.com/ref/${a.affiliate_code}`,
  }));

  const affiliateById = new Map(affiliates.map((a) => [a.id, a]));
  const commissions: AffiliateCommissionRow[] = (commissionsRes.data ?? []).map((c: AffiliateCommissionRow) => {
    const aff = affiliateById.get(c.affiliate_id);
    const fraudFlags: string[] = [];
    if (aff?.user_id && aff.user_id === c.referred_user_id) fraudFlags.push("self_referral");
    if (c.commission_pct > 25) fraudFlags.push("high_commission_pct");
    return {
      ...c,
      affiliate_code: aff?.affiliate_code ?? "unknown",
      fraudFlags,
    };
  });

  const payingCustomerReferrals = new Set(
    allRefs.filter((r) => paidUsers.has(r.referred_user_id)).map((r) => r.referred_user_id),
  ).size;
  const payingConversionRatePct =
    allRefs.length > 0 ? Math.round((payingCustomerReferrals / allRefs.length) * 1000) / 10 : null;

  return {
    settings,
    summary: {
      totalReferrals: allRefs.length,
      paidReferrals: analysis.paidCount,
      payingCustomerReferrals,
      payingConversionRatePct,
      conversionRatePct: analysis.conversionRatePct,
      selfReferralCount: analysis.selfReferralCount,
      duplicateRewardCount: analysis.duplicateRewardCount,
    },
    ledger: {
      page,
      pageSize,
      total,
      totalPages,
      rows: ledgerRows,
    },
    affiliates,
    commissions,
  };
}

export async function saveReferralProgramSettingsServer(
  actorUserId: string,
  input: { proposedAffiliateCommissionPct: number; affiliateRulesActive: boolean },
  stepUp?: StepUpContext,
): Promise<ReferralProgramSettingsRow> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "referrals.settings.update",
    resourceType: "referral_program_settings",
  });

  if (input.affiliateRulesActive) {
    throw new Error(
      "Affiliate commission rules cannot be activated in this release (affiliate_rules_active must remain false; manual foundation only).",
    );
  }

  const pct = Math.min(50, Math.max(0, Number(input.proposedAffiliateCommissionPct) || 0));
  // Preserve REFERRER_REWARD=5 and REFERRED_REWARD=50
  const payload = {
    id: true,
    referrer_reward: REFERRER_REWARD,
    referred_reward: REFERRED_REWARD,
    proposed_affiliate_commission_pct: pct,
    affiliate_rules_active: false,
    updated_by: actorUserId,
    updated_at: new Date().toISOString(),
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (supabaseAdmin as any)
    .from("referral_program_settings")
    .upsert(payload, { onConflict: "id" })
    .select("*")
    .single();
  if (res.error) throw res.error;

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "referrals.settings.update",
    resourceType: "referral_program_settings",
    outcome: "success",
    metadata: { proposedAffiliateCommissionPct: pct, affiliateRulesActive: false },
  });

  return res.data as ReferralProgramSettingsRow;
}

export async function saveAffiliateProfileServer(
  actorUserId: string,
  input: {
    affiliateCode: string;
    displayName: string;
    status: "draft" | "active" | "paused";
    proposedCommissionPct: number;
    commissionActive?: boolean;
    notes?: string | null;
  },
  stepUp?: StepUpContext,
): Promise<AffiliateProfileRow> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "affiliates.profile.create",
    resourceType: "affiliate_profiles",
  });

  if (input.commissionActive) {
    throw new Error(
      "Affiliate commissions cannot be activated in this release (commission_active must remain false).",
    );
  }

  const cleanCode = input.affiliateCode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!cleanCode) throw new Error("Affiliate code must contain letters or numbers.");

  const payload = {
    affiliate_code: cleanCode,
    display_name: input.displayName.trim(),
    status: input.status,
    proposed_commission_pct: Math.min(50, Math.max(0, Number(input.proposedCommissionPct) || 0)),
    commission_active: false, // NEVER auto-issue credits/cash/payouts
    notes: input.notes?.trim() || null,
    created_by: actorUserId,
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (supabaseAdmin as any).from("affiliate_profiles").insert(payload).select("*").single();
  if (res.error) throw res.error;

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "affiliates.profile.create",
    resourceType: "affiliate_profiles",
    resourceId: res.data.id,
    outcome: "success",
    metadata: { affiliateCode: cleanCode, status: input.status },
  });

  return {
    ...(res.data as AffiliateProfileRow),
    campaignLink: `https://njikotrade.com/ref/${cleanCode}`,
  };
}

export async function reviewAffiliateCommissionServer(
  actorUserId: string,
  input: {
    commissionId: string;
    status: "approved" | "rejected" | "void";
    reviewNote?: string | null;
  },
  stepUp?: StepUpContext,
): Promise<void> {
  await requireAdminStepUp({
    actorUserId,
    authSessionId: stepUp?.authSessionId,
    stepUpToken: stepUp?.stepUpToken,
    action: "affiliates.commission.review",
    resourceType: "affiliate_commissions",
    resourceId: input.commissionId,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (supabaseAdmin as any)
    .from("affiliate_commissions")
    .update({
      status: input.status,
      review_note: input.reviewNote?.trim() || null,
      reviewed_at: new Date().toISOString(),
      reviewed_by: actorUserId,
    })
    .eq("id", input.commissionId);
  if (res.error) throw res.error;

  await recordAdminAuditServer({
    adminUserId: actorUserId,
    action: "affiliates.commission.review",
    resourceType: "affiliate_commissions",
    resourceId: input.commissionId,
    outcome: "success",
    metadata: { status: input.status },
  });
}
