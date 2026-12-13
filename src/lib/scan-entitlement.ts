/**
 * Shared 3-free-scan onboarding entitlement & progress rules.
 * Both client UI and server-side scan entry points rely on recorded DB allowance
 * columns (`onboarding_free_scans_granted` / `onboarding_free_scans_used`) rather
 * than inferring limits from `free_scans_remaining` alone.
 */

export const FREE_ONBOARDING_SCANS = 3;

export type ProfileEntitlementFields = {
  credits?: number | null;
  free_scans_remaining?: number | null;
  free_scans_expires_at?: string | null;
  onboarding_free_scans_granted?: number | null;
  onboarding_free_scans_used?: number | null;
  signup_bonus_claimed?: boolean | null;
  subscription_credits?: number | null;
  subscription_expires_at?: string | null;
  subscription_plan?: string | null;
};

export type ScanEntitlement = {
  freeLimit: number;
  freeRemaining: number;
  freeUsed: number;
  freeActive: boolean;
  freeExhausted: boolean;
  freeExpired: boolean;
  /** True while a newly created profile hasn't finished its device eligibility check yet. */
  pendingOnboardingCheck: boolean;
  /** True when the account completed eligibility check with 0 free scans granted (repeat device). */
  ineligibleForFreeScans: boolean;
  hasActiveSubscription: boolean;
  subscriptionCredits: number;
  walletCredits: number;
  availablePaidCredits: number;
  hasPaidEntitlement: boolean;
  canScan: boolean;
  paywallRequired: boolean;
  source: "free" | "paid" | "pending" | "blocked";
};

export function evaluateScanEntitlement(
  profile: ProfileEntitlementFields | null | undefined,
  scanCost: number,
  nowMs: number = Date.now(),
): ScanEntitlement {
  const safeCost = Math.max(0, Number(scanCost) || 0);
  const expMs = profile?.free_scans_expires_at
    ? new Date(profile.free_scans_expires_at).getTime()
    : null;
  const hasWindow = expMs != null && Number.isFinite(expMs);
  const freeExpired = hasWindow ? (expMs as number) <= nowMs : false;

  const hasRecordedGrant = profile?.onboarding_free_scans_granted != null;
  const recordedGranted = Math.max(
    0,
    Math.floor(Number(profile?.onboarding_free_scans_granted ?? 0)),
  );
  const recordedUsed = Math.max(
    0,
    Math.floor(Number(profile?.onboarding_free_scans_used ?? 0)),
  );
  const rawRemaining = Math.max(0, Math.floor(Number(profile?.free_scans_remaining ?? 0)));

  const freeLimit = hasRecordedGrant
    ? recordedGranted
    : rawRemaining > 0
      ? Math.max(FREE_ONBOARDING_SCANS, rawRemaining)
      : 0;

  const freeUsed = hasRecordedGrant
    ? Math.min(freeLimit, recordedUsed)
    : freeLimit > 0
      ? Math.max(0, freeLimit - rawRemaining)
      : 0;

  // Enforce the recorded allowance bound rather than trusting raw free_scans_remaining alone.
  const boundedRemaining = freeLimit > 0 ? Math.min(rawRemaining, Math.max(0, freeLimit - freeUsed)) : 0;
  const freeRemaining = freeExpired ? 0 : boundedRemaining;
  const freeActive = freeLimit > 0 && freeRemaining > 0;

  const claimed = Boolean(profile?.signup_bonus_claimed);
  const ineligibleForFreeScans = claimed && freeLimit === 0 && freeRemaining === 0;
  const freeExhausted = !freeActive && (freeLimit > 0 || ineligibleForFreeScans);

  const subExpMs = profile?.subscription_expires_at
    ? new Date(profile.subscription_expires_at).getTime()
    : null;
  const hasActiveSubscription =
    subExpMs != null && Number.isFinite(subExpMs) && subExpMs > nowMs;
  const subscriptionCredits = hasActiveSubscription
    ? Math.max(0, Math.floor(Number(profile?.subscription_credits ?? 0)))
    : 0;
  const walletCredits = Math.max(0, Math.floor(Number(profile?.credits ?? 0)));
  const availablePaidCredits = subscriptionCredits + walletCredits;
  const hasPaidEntitlement = safeCost <= 0 || availablePaidCredits >= safeCost;

  // Do not show a false paywall while a new profile is still completing its initial
  // device eligibility check (`signup_bonus_claimed === false` and no paid entitlement yet).
  const pendingOnboardingCheck =
    Boolean(profile) && !claimed && freeLimit === 0 && freeRemaining === 0 && !hasPaidEntitlement;

  const canScan = freeActive || hasPaidEntitlement;
  const paywallRequired = Boolean(profile) && !pendingOnboardingCheck && !canScan;
  const source: ScanEntitlement["source"] = freeActive
    ? "free"
    : hasPaidEntitlement
      ? "paid"
      : pendingOnboardingCheck
        ? "pending"
        : "blocked";

  return {
    freeLimit,
    freeRemaining,
    freeUsed,
    freeActive,
    freeExhausted,
    freeExpired,
    pendingOnboardingCheck,
    ineligibleForFreeScans,
    hasActiveSubscription,
    subscriptionCredits,
    walletCredits,
    availablePaidCredits,
    hasPaidEntitlement,
    canScan,
    paywallRequired,
    source,
  };
}

export type FreeScanProgressInfo = {
  used: number;
  remaining: number;
  limit: number;
  pct: number;
  headline: string;
  subline: string;
  showPaywallAfterScan: boolean;
};

export function describeFreeScanProgress(args: {
  remaining: number;
  used?: number | null;
  limit?: number | null;
}): FreeScanProgressInfo {
  const limit = Math.max(1, Math.floor(Number(args.limit ?? FREE_ONBOARDING_SCANS)));
  const remaining = Math.max(0, Math.floor(Number(args.remaining ?? 0)));
  const used = Math.min(
    limit,
    Math.max(0, Math.floor(Number(args.used ?? Math.max(0, limit - remaining)))),
  );
  const pct = Math.min(100, Math.max(0, Math.round((used / limit) * 100)));

  if (remaining > 0) {
    return {
      used,
      remaining,
      limit,
      pct,
      headline: `Free scan ${used} of ${limit} complete`,
      subline: `${remaining} free scan${remaining === 1 ? "" : "s"} left on your trial — 0 CR charged.`,
      showPaywallAfterScan: false,
    };
  }

  return {
    used,
    remaining: 0,
    limit,
    pct: 100,
    headline: `All ${limit} free scans used`,
    subline: "Upgrade to a subscription plan to keep scanning.",
    showPaywallAfterScan: true,
  };
}

export type SubscriptionDisplayState = {
  status: "active" | "expired" | "none";
  planName: string | null;
  dailyAllowance: number;
  remainingDailyCredits: number;
  permanentWalletCredits: number;
  totalAvailableCredits: number;
  expiresAtIso: string | null;
  expiresLabel: string | null;
  nextRefillAtIso: string | null;
  nextRefillLabel: string | null;
  hasNextRefillBeforeExpiry: boolean;
  endsBeforeNextRefill: boolean;
};

export function formatSubscriptionWatTime(isoOrDate: string | Date): string | null {
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (!Number.isFinite(d.getTime())) return null;
  try {
    const formatted = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Lagos",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
    return `${formatted} WAT`;
  } catch {
    return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  }
}

export function describeSubscriptionState(
  profile:
    | (ProfileEntitlementFields & {
        subscription_daily_credits?: number | null;
        subscription_next_refill_at?: string | null;
      })
    | null
    | undefined,
  fallbackDailyAllowance = 0,
  nowMs: number = Date.now(),
): SubscriptionDisplayState {
  const permanentWalletCredits = Math.max(0, Math.floor(Number(profile?.credits ?? 0)));
  const planName =
    typeof profile?.subscription_plan === "string" && profile.subscription_plan.trim()
      ? profile.subscription_plan.trim()
      : null;

  const expMs = profile?.subscription_expires_at
    ? new Date(profile.subscription_expires_at).getTime()
    : null;
  const hasValidExp = expMs != null && Number.isFinite(expMs);
  const active = Boolean(planName && hasValidExp && (expMs as number) > nowMs);
  const expired = !active && Boolean(hasValidExp && (expMs as number) <= nowMs);

  const status: SubscriptionDisplayState["status"] = active
    ? "active"
    : expired
      ? "expired"
      : "none";

  const recordedDaily = Math.max(
    0,
    Math.floor(Number(profile?.subscription_daily_credits ?? 0)),
  );
  const dailyAllowance = active
    ? recordedDaily > 0
      ? recordedDaily
      : Math.max(0, Math.floor(fallbackDailyAllowance))
    : 0;
  const remainingDailyCredits = active
    ? Math.max(0, Math.floor(Number(profile?.subscription_credits ?? 0)))
    : 0;

  const nextUtcMidnightMs = (() => {
    const d = new Date(nowMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
  })();
  const rawNextRefillMs = profile?.subscription_next_refill_at
    ? new Date(profile.subscription_next_refill_at).getTime()
    : null;
  const nextRefillMs =
    active && rawNextRefillMs != null && Number.isFinite(rawNextRefillMs) && rawNextRefillMs > nowMs
      ? rawNextRefillMs
      : active
        ? nextUtcMidnightMs
        : null;

  const hasNextRefillBeforeExpiry = Boolean(
    active && nextRefillMs != null && hasValidExp && nextRefillMs < (expMs as number),
  );
  const endsBeforeNextRefill = Boolean(
    active && nextRefillMs != null && hasValidExp && nextRefillMs >= (expMs as number),
  );

  const expiresAtIso =
    hasValidExp && profile?.subscription_expires_at
      ? new Date(expMs as number).toISOString()
      : null;
  const expiresLabel = expiresAtIso ? formatSubscriptionWatTime(expiresAtIso) : null;

  const nextRefillAtIso = hasNextRefillBeforeExpiry && nextRefillMs != null
    ? new Date(nextRefillMs).toISOString()
    : null;
  const nextRefillLabel = nextRefillAtIso ? formatSubscriptionWatTime(nextRefillAtIso) : null;

  return {
    status,
    planName,
    dailyAllowance,
    remainingDailyCredits,
    permanentWalletCredits,
    totalAvailableCredits: permanentWalletCredits + remainingDailyCredits,
    expiresAtIso,
    expiresLabel,
    nextRefillAtIso,
    nextRefillLabel,
    hasNextRefillBeforeExpiry,
    endsBeforeNextRefill,
  };
}
