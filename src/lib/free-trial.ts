import { useEffect, useState } from "react";
import { useMyProfile } from "@/lib/session";
import { evaluateScanEntitlement, FREE_ONBOARDING_SCANS } from "@/lib/scan-entitlement";

export const FREE_TRIAL_SCANS = FREE_ONBOARDING_SCANS;

export type FreeTrialState = {
  /** Free scans that are still usable right now. */
  remaining: number;
  /** Free onboarding scans already consumed. */
  used: number;
  /** Total scans granted for the trial (typically 3, or 0 if device ineligible). */
  total: number;
  /** Milliseconds until any expiry window closes (0 when absent/expired). */
  msLeft: number;
  active: boolean;
  expired: boolean;
  /** True once the trial is exhausted or unavailable (0 free scans left). */
  ended: boolean;
  /** True while onboarding eligibility check is still resolving for a new account. */
  pendingCheck: boolean;
  /** True when the account completed eligibility check with 0 free scans granted (e.g. repeat device). */
  ineligible: boolean;
  /** e.g. "3 Free Scans left" */
  label: string;
  /** e.g. "1 of 3 free scans used · 2 free scans left" */
  counterLabel: string;
};

function fmt(ms: number) {
  const total = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m`;
}

/**
 * Reads the database-backed 3-free-scan onboarding allowance and progress.
 * The backend enforces the allowance and locks out repeat devices and scan #4.
 */
export function useFreeTrial(): FreeTrialState {
  const { data: profile } = useMyProfile();
  const [now, setNow] = useState(() => Date.now());

  const expiresAt = (profile as any)?.free_scans_expires_at
    ? new Date((profile as any).free_scans_expires_at).getTime()
    : null;
  const rawRemaining = Number(profile?.free_scans_remaining ?? 0);
  const hasWindow = expiresAt != null && Number.isFinite(expiresAt);

  useEffect(() => {
    if (!hasWindow || rawRemaining <= 0) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [hasWindow, rawRemaining]);

  const ent = evaluateScanEntitlement(profile, 0, now);
  const msLeft = hasWindow ? Math.max(0, (expiresAt as number) - now) : 0;

  const label = ent.freeActive
    ? hasWindow
      ? `${ent.freeRemaining} Free Scan${ent.freeRemaining === 1 ? "" : "s"} • ${fmt(msLeft)}`
      : `${ent.freeRemaining} Free Scan${ent.freeRemaining === 1 ? "" : "s"}`
    : "0 Free Scans";

  const counterLabel = ent.freeActive
    ? ent.freeUsed > 0
      ? `${ent.freeUsed} of ${ent.freeLimit} free scans used · ${ent.freeRemaining} free scan${ent.freeRemaining === 1 ? "" : "s"} left`
      : `${ent.freeRemaining} of ${ent.freeLimit} free scans available`
    : ent.ineligibleForFreeScans
      ? "Starter trial already claimed on this device"
      : `${ent.freeUsed || FREE_TRIAL_SCANS} of ${ent.freeLimit || FREE_TRIAL_SCANS} free scans used`;

  return {
    remaining: ent.freeRemaining,
    used: ent.freeUsed,
    total: ent.freeLimit,
    msLeft,
    active: ent.freeActive,
    expired: ent.freeExpired,
    ended: !ent.freeActive && !ent.pendingOnboardingCheck && !!profile,
    pendingCheck: ent.pendingOnboardingCheck,
    ineligible: ent.ineligibleForFreeScans,
    label,
    counterLabel,
  };
}

/**
 * Nudges the user at 6h and 18h after signup while free scans are unused.
 * Returns the banner to show, or null.
 */
export function useFreeTrialReminder() {
  const { data: profile } = useMyProfile();
  const trial = useFreeTrial();
  const [dismissed, setDismissed] = useState<string[]>([]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      setDismissed(JSON.parse(window.localStorage.getItem("njiko_trial_nudges") ?? "[]"));
    } catch {
      setDismissed([]);
    }
  }, []);

  const createdAt = profile?.created_at ? new Date(profile.created_at).getTime() : null;
  if (!trial.active || !createdAt) return null;

  const hours = (Date.now() - createdAt) / 3_600_000;
  const stage = hours >= 18 ? "18h" : hours >= 6 ? "6h" : null;
  if (!stage || dismissed.includes(stage)) return null;

  return {
    stage,
    message:
      "⚡ Don't let your setups slip! Your free AI scans are waiting. Scan your Gold / Forex chart now.",
    timeLeft: trial.label,
    dismiss: () => {
      const next = [...dismissed, stage];
      setDismissed(next);
      try {
        window.localStorage.setItem("njiko_trial_nudges", JSON.stringify(next));
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * Legacy export retained as a strict no-op: daily free refills are retired so
 * users cannot unlock a 4th free scan after completing their 3-scan trial.
 */
export function useDailyFreeScan() {
  return {
    eligible: false,
    ready: false,
    nextLabel: "",
  };
}
