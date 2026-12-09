import { useEffect, useState } from "react";
import { useMyProfile } from "@/lib/session";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export const FREE_TRIAL_SCANS = 3;

export type FreeTrialState = {
  /** Free scans that are still usable right now (0 once the window lapses). */
  remaining: number;
  /** Total scans granted at signup. */
  total: number;
  /** Milliseconds until the 24h welcome window closes (0 when expired/absent). */
  msLeft: number;
  active: boolean;
  expired: boolean;
  /** True once the trial existed and is now over (used up or timed out). */
  ended: boolean;
  /** e.g. "3 Free Scans • Expires in 12h 04m" */
  label: string;
  /** e.g. "2 of 3 free scans left · 18h remaining" */
  counterLabel: string;
};

function fmt(ms: number) {
  const total = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m`;
}

function shortFmt(ms: number) {
  const mins = Math.max(0, Math.floor(ms / 60000));
  if (mins >= 60) return `${Math.floor(mins / 60)}h remaining`;
  return `${mins}m remaining`;
}

/**
 * The welcome allowance is 3 AI scans that expire 24 hours after signup.
 * The database is the source of truth (consume_free_scan zeroes the balance
 * once the window lapses); this hook mirrors that rule in the UI so an expired
 * trial never looks usable.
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

  const msLeft = hasWindow ? Math.max(0, (expiresAt as number) - now) : 0;
  const expired = hasWindow ? msLeft <= 0 : false;
  const remaining = expired ? 0 : rawRemaining;
  const active = remaining > 0 && (!hasWindow || msLeft > 0);

  return {
    remaining,
    total: FREE_TRIAL_SCANS,
    msLeft,
    expired,
    active,
    ended: !active,
    label: hasWindow
      ? `${remaining} Free Scan${remaining === 1 ? "" : "s"} • Expires in ${fmt(msLeft)}`
      : `${remaining} Free Scan${remaining === 1 ? "" : "s"}`,
    counterLabel: hasWindow
      ? `${remaining} of ${FREE_TRIAL_SCANS} free scans left · ${shortFmt(msLeft)}`
      : `${remaining} of ${FREE_TRIAL_SCANS} free scans left`,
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

function msUntilUtcMidnight(now: number) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

/**
 * Daily refill: once per UTC day, a user with 0 credits and 0 free scans gets
 * 1 non-stackable free scan. Claimed lazily when the Scan screen opens.
 */
export function useDailyFreeScan() {
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const credits = Number(profile?.credits ?? 0);
  const remaining = Number(profile?.free_scans_remaining ?? 0);
  const uid = profile?.id;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Claim on open and again whenever the UTC day rolls over while the page is open.
  const day = new Date(now).toISOString().slice(0, 10);
  useEffect(() => {
    if (!uid || credits > 0 || remaining > 0) return;
    void (async () => {
      const { data } = await (supabase.rpc as any)("claim_daily_free_scan");
      if (data?.granted) qc.invalidateQueries({ queryKey: ["profile", "me"] });
    })();
  }, [uid, credits, remaining, day, qc]);

  const ms = msUntilUtcMidnight(now);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return {
    eligible: !!uid && credits <= 0,
    ready: remaining > 0,
    nextLabel: h > 0 ? `${h} hour${h === 1 ? "" : "s"} ${m}m` : `${m} min`,
  };
}
