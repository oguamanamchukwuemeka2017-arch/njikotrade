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
