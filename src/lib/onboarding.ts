import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useMyProfile, useSession } from "@/lib/session";
import {
  evaluateScanEntitlement,
  FREE_ONBOARDING_SCANS,
  type ProfileEntitlementFields,
} from "@/lib/scan-entitlement";

export type GuidedOnboardingPref = "active" | "skipped";

export type OnboardingEntitlementKind =
  | "completed"
  | "eligible_free"
  | "eligible_paid"
  | "pending_eligibility"
  | "device_claimed_blocked"
  | "trial_exhausted_no_scan";

export type GuidedOnboardingState = {
  needsOnboarding: boolean;
  completedFirstScan: boolean;
  entitlementKind: OnboardingEntitlementKind;
  freeRemaining: number;
  freeLimit: number;
  hasPaidEntitlement: boolean;
  canStartScan: boolean;
  headline: string;
  explanation: string;
};

export type OnboardingProfileSnapshot = ProfileEntitlementFields & {
  id?: string | null;
  settled_trades?: number | null;
  unresolved_trades?: number | null;
  account_type?: string | null;
  risk_per_trade_pct?: number | null;
  timezone?: string | null;
};

const ONBOARDING_PREF_PREFIX = "njiko:first_scan_onboarding:v1:";

export const VERDICT_GUIDE: ReadonlyArray<{
  code: "BUY" | "SELL" | "PENDING" | "CONDITIONAL" | "WAIT";
  title: string;
  summary: string;
}> = [
  {
    code: "BUY",
    title: "BUY",
    summary: "Bullish setup qualified with defined entry, stop loss, and take-profit targets.",
  },
  {
    code: "SELL",
    title: "SELL",
    summary: "Bearish setup qualified with defined entry, stop loss, and take-profit targets.",
  },
  {
    code: "PENDING",
    title: "PENDING (Limit / Stop)",
    summary: "Wait for price to pull back or break into the exact trigger level before entry.",
  },
  {
    code: "CONDITIONAL",
    title: "CONDITIONAL",
    summary: "Close to qualifying — wait for the stated confirmation rule on the chart first.",
  },
  {
    code: "WAIT",
    title: "WAIT",
    summary: "Setup does not pass the risk/structure checklist right now — protects capital (0 CR on free trial; 15 CR review fee on paid scans).",
  },
];

export const SCREENSHOT_CHECKLIST: readonly string[] = [
  "Use a clean MT4, MT5, or TradingView candlestick screenshot.",
  "Keep the pair name, timeframe, and right-hand price axis clearly visible.",
  "Zoom out slightly so recent swing highs, swing lows, and current price are in frame.",
  "If you already have an open trade on the chart, NjikoTrade detects it automatically.",
];

export const BASELINE_ACTIVATION_METRICS = {
  baselineFirstScanRatePct: 39.04,
  baselineRegisteredUsers: 963,
  baselineFirstScanUsers: 376,
  targetFirstScanRatePct: 55.0,
} as const;

export function hasCompletedFirstAiScan(
  profile: OnboardingProfileSnapshot | null | undefined,
  hasAnyAiScanRow?: boolean | null,
): boolean {
  if (!profile) return false;
  if (Number(profile.onboarding_free_scans_used ?? 0) > 0) return true;
  if (Number(profile.settled_trades ?? 0) > 0) return true;
  if (Number(profile.unresolved_trades ?? 0) > 0) return true;
  return Boolean(hasAnyAiScanRow);
}

/**
 * Pure onboarding state evaluator separating zero-scan eligible users,
 * zero-scan repeat-device / exhausted users, paid zero-scan users, and completed scanners.
 */
export function evaluateGuidedOnboarding(
  profile: OnboardingProfileSnapshot | null | undefined,
  opts: {
    hasAnyAiScanRow?: boolean | null;
    scanCost?: number;
    nowMs?: number;
  } = {},
): GuidedOnboardingState {
  if (!profile) {
    return {
      needsOnboarding: false,
      completedFirstScan: false,
      entitlementKind: "pending_eligibility",
      freeRemaining: 0,
      freeLimit: FREE_ONBOARDING_SCANS,
      hasPaidEntitlement: false,
      canStartScan: false,
      headline: "Sign in to start scanning",
      explanation: "Sign in to check your free onboarding scans and analyze your chart.",
    };
  }

  const completed = hasCompletedFirstAiScan(profile, opts.hasAnyAiScanRow);
  const ent = evaluateScanEntitlement(profile, opts.scanCost ?? 60, opts.nowMs ?? Date.now());

  if (completed) {
    return {
      needsOnboarding: false,
      completedFirstScan: true,
      entitlementKind: "completed",
      freeRemaining: ent.freeRemaining,
      freeLimit: ent.freeLimit || FREE_ONBOARDING_SCANS,
      hasPaidEntitlement: ent.hasPaidEntitlement,
      canStartScan: ent.canScan,
      headline: "First scan completed",
      explanation: "You have already completed an AI chart scan.",
    };
  }

  if (ent.pendingOnboardingCheck) {
    return {
      needsOnboarding: true,
      completedFirstScan: false,
      entitlementKind: "pending_eligibility",
      freeRemaining: 0,
      freeLimit: FREE_ONBOARDING_SCANS,
      hasPaidEntitlement: false,
      canStartScan: false,
      headline: "Checking free-scan eligibility",
      explanation: "Confirming one-time device eligibility for your 3 free starter AI scans.",
    };
  }

  if (ent.freeActive) {
    const limit = ent.freeLimit || FREE_ONBOARDING_SCANS;
    return {
      needsOnboarding: true,
      completedFirstScan: false,
      entitlementKind: "eligible_free",
      freeRemaining: ent.freeRemaining,
      freeLimit: limit,
      hasPaidEntitlement: ent.hasPaidEntitlement,
      canStartScan: true,
      headline: `Your ${ent.freeRemaining} free AI chart scans are ready`,
      explanation: `Upload any clean chart screenshot on /scan to run your first AI review at 0 CR (${ent.freeRemaining} of ${limit} free scans available).`,
    };
  }

  if (ent.hasPaidEntitlement) {
    return {
      needsOnboarding: true,
      completedFirstScan: false,
      entitlementKind: "eligible_paid",
      freeRemaining: 0,
      freeLimit: ent.freeLimit || FREE_ONBOARDING_SCANS,
      hasPaidEntitlement: true,
      canStartScan: true,
      headline: "Ready for your first AI chart scan",
      explanation: ent.hasActiveSubscription
        ? "Your active subscription daily credits are ready — upload a chart whenever you are ready."
        : "Your wallet credits are ready — upload a chart whenever you are ready.",
    };
  }

  if (ent.ineligibleForFreeScans) {
    return {
      needsOnboarding: true,
      completedFirstScan: false,
      entitlementKind: "device_claimed_blocked",
      freeRemaining: 0,
      freeLimit: 0,
      hasPaidEntitlement: false,
      canStartScan: false,
      headline: "Starter trial already claimed on this device",
      explanation:
        "Free onboarding scans are limited to one eligible account per physical device. You can preview the 0-CR Sample Scan, watch tutorials, or subscribe in Wallet to scan.",
    };
  }

  return {
    needsOnboarding: true,
    completedFirstScan: false,
    entitlementKind: "trial_exhausted_no_scan",
    freeRemaining: 0,
    freeLimit: ent.freeLimit || FREE_ONBOARDING_SCANS,
    hasPaidEntitlement: false,
    canStartScan: false,
    headline: "No free scans remaining",
    explanation:
      "Your starter trial window has ended or no free scans remain on this account. View the 0-CR Sample Scan or subscribe in Wallet to unlock scanning.",
  };
}

/**
 * Navigation safeguard: only genuine new signups without a higher-priority deep link or
 * deletion-reauth target are guided to `/scan?onboarding=1`; returning sign-ins always go to `/`.
 */
export function resolvePostAuthDestination(args: {
  isGenuineNewSignup: boolean;
  deletionReturn?: { to: string; search?: Record<string, unknown> } | null;
}): { to: "/" | "/scan" | string; search?: Record<string, unknown> } {
  if (args.deletionReturn) {
    return args.deletionReturn;
  }
  if (args.isGenuineNewSignup) {
    return { to: "/scan", search: { onboarding: "1" } };
  }
  return { to: "/" };
}

/** Sanitizes client-visible scan failure errors into coarse funnel telemetry buckets. */
export function classifyScanFailureCategory(
  rawMessage: string,
): "overload" | "timeout" | "ineligible" | "validation" | "network" | "other" {
  const m = rawMessage.toLowerCase();
  if (m.includes("overload") || m.includes("503") || m.includes("busy") || m.includes("rate limit")) {
    return "overload";
  }
  if (m.includes("timeout") || m.includes("timed out") || m.includes("connection_interrupted")) {
    return "timeout";
  }
  if (
    m.includes("subscription_required") ||
    m.includes("insufficient_credits") ||
    m.includes("claimed on this device") ||
    m.includes("all 3 free scans used")
  ) {
    return "ineligible";
  }
  if (m.includes("choose a chart") || m.includes("enter the pair") || m.includes("image too large")) {
    return "validation";
  }
  if (m.includes("fetch") || m.includes("network")) {
    return "network";
  }
  return "other";
}

export function readGuidedOnboardingPref(userId: string | null | undefined): GuidedOnboardingPref {
  if (typeof window === "undefined" || !userId) return "active";
  try {
    const raw = window.localStorage.getItem(`${ONBOARDING_PREF_PREFIX}${userId}`);
    return raw === "skipped" ? "skipped" : "active";
  } catch {
    return "active";
  }
}

export function writeGuidedOnboardingPref(
  userId: string | null | undefined,
  pref: GuidedOnboardingPref,
): void {
  if (typeof window === "undefined" || !userId) return;
  try {
    const key = `${ONBOARDING_PREF_PREFIX}${userId}`;
    if (pref === "active") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, "skipped");
    window.dispatchEvent(new CustomEvent("njiko:onboarding-pref-change"));
  } catch {
    /* ignore */
  }
}

/**
 * Shared client hook resolving guided first-scan status and SSR-safe skip/resume state.
 */
export function useGuidedOnboarding() {
  const session = useSession();
  const { data: profile, isLoading: profileLoading } = useMyProfile();
  const uid = session?.user?.id ?? null;

  const quickCompleted = Boolean(
    profile &&
      (Number(profile.onboarding_free_scans_used ?? 0) > 0 ||
        Number(profile.settled_trades ?? 0) > 0 ||
        Number(profile.unresolved_trades ?? 0) > 0),
  );
  const unusedFreeGrantConfirmed = Boolean(
    profile &&
      !quickCompleted &&
      Number(profile.onboarding_free_scans_granted ?? 0) > 0 &&
      Number(profile.onboarding_free_scans_used ?? 0) === 0 &&
      Number(profile.free_scans_remaining ?? 0) > 0,
  );
  const skipAiScanCheck = quickCompleted || unusedFreeGrantConfirmed;

  // Only query `trades` when `profile` has 0 free/settled/unresolved signals (e.g. paid-first or repeat-device).
  const aiScanCheckQ = useQuery({
    queryKey: ["onboarding", "has-ai-scan", uid],
    enabled: Boolean(uid && profile && !skipAiScanCheck),
    staleTime: 60_000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from("trades")
        .select("id", { count: "exact", head: true })
        .eq("user_id", uid!)
        .or("source.is.null,source.neq.manual");
      if (error) throw error;
      return (count ?? 0) > 0;
    },
  });

  const [pref, setPref] = useState<GuidedOnboardingPref>("active");

  useEffect(() => {
    const sync = () => setPref(readGuidedOnboardingPref(uid));
    sync();
    window.addEventListener("njiko:onboarding-pref-change", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("njiko:onboarding-pref-change", sync);
      window.removeEventListener("storage", sync);
    };
  }, [uid]);

  const knownHasScan = quickCompleted ? true : unusedFreeGrantConfirmed ? false : aiScanCheckQ.data;
  const stillCheckingDb = Boolean(uid && profile && !skipAiScanCheck && aiScanCheckQ.isLoading);

  const state = evaluateGuidedOnboarding(profile, {
    hasAnyAiScanRow: knownHasScan ?? false,
  });

  const visible = Boolean(uid && profile && !profileLoading && !stillCheckingDb && state.needsOnboarding);

  return {
    userId: uid,
    profile,
    state,
    visible,
    skipped: pref === "skipped",
    skip: () => writeGuidedOnboardingPref(uid, "skipped"),
    resume: () => writeGuidedOnboardingPref(uid, "active"),
  };
}
