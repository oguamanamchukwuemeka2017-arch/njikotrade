import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { showRewardedAdModal, hasRewardedAdHost } from "@/lib/ad-modal";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";
import { showRewardedAdReward, ADMOB_REWARDED_UNIT_ID } from "@/lib/admob-init";

/** Supported rewarded-ad networks. Only one is active at a time. */
export const AD_NETWORKS = [
  {
    key: "stub",
    label: "Stub adapter (testing)",
    hint: "Mock 15s rewarded ad — works everywhere, no credentials.",
    fields: [] as Array<{ key: string; label: string; placeholder?: string }>,
  },
  {
    key: "admob",
    label: "Google AdMob",
    hint: "Requires a native wrapper (Capacitor/TWA) to actually serve ads.",
    fields: [
      { key: "app_id", label: "App ID", placeholder: "ca-app-pub-…~…" },
      { key: "rewarded_unit_id", label: "Rewarded ad unit ID", placeholder: "ca-app-pub-…/…" },
    ],
  },
  {
    key: "unity",
    label: "Unity Ads",
    hint: "Requires a native wrapper (Capacitor/TWA) to actually serve ads.",
    fields: [
      { key: "game_id", label: "Game ID", placeholder: "1234567" },
      { key: "placement_id", label: "Placement ID", placeholder: "Rewarded_Android" },
    ],
  },
  {
    key: "web",
    label: "Web network (AdSense H5 / Adsterra)",
    hint: "Browser-native rewarded units — works in the PWA today.",
    fields: [
      { key: "publisher_id", label: "Publisher / site ID", placeholder: "pub-…" },
      { key: "unit_id", label: "Ad unit / zone ID", placeholder: "optional" },
    ],
  },
] as const;

export type AdNetworkKey = (typeof AD_NETWORKS)[number]["key"];

export type AdNetworkRow = {
  network: string;
  enabled: boolean;
  credentials: Record<string, string>;
};

export type GateStatus = {
  gate_enabled: boolean;
  free_limit: number;
  ad_limit: number;
  scans_used: number;
  ad_unlocks: number;
  credits: number;
  applies: boolean;
  remaining: number;
};

export type MonetizationSettings = {
  gate_enabled: boolean;
  daily_free_scans: number;
  daily_ad_unlocks: number;
};

export function useMonetizationSettings() {
  return useQuery({
    queryKey: ["monetization-settings"],
    staleTime: 60_000,
    queryFn: async (): Promise<MonetizationSettings> => {
      const { data, error } = await supabase
        .from("monetization_settings")
        .select("gate_enabled,daily_free_scans,daily_ad_unlocks")
        .maybeSingle();
      if (error) throw error;
      return data ?? { gate_enabled: true, daily_free_scans: 2, daily_ad_unlocks: 2 };
    },
  });
}

export function useAdNetworks() {
  return useQuery({
    queryKey: ["ad-networks"],
    staleTime: 60_000,
    queryFn: async (): Promise<AdNetworkRow[]> => {
      const { data, error } = await supabase.from("ad_networks").select("network,enabled,credentials");
      if (error) throw error;
      return (data ?? []).map((r) => ({
        network: r.network,
        enabled: !!r.enabled,
        credentials: (r.credentials ?? {}) as Record<string, string>,
      }));
    },
  });
}

/** Daily gate counters for the signed-in user. */
export function useScanGate(enabled = true) {
  return useQuery({
    queryKey: ["scan-gate"],
    enabled,
    staleTime: 10_000,
    queryFn: async (): Promise<GateStatus | null> => {
      const { data, error } = await supabase.rpc("scan_gate_status");
      if (error) throw error;
      return (data ?? null) as unknown as GateStatus | null;
    },
  });
}

/**
 * Plays a rewarded ad for the active network and resolves true when the reward
 * is earned. Networks that need a native wrapper are not available in the PWA,
 * so they degrade to the visible web placement instead of breaking the flow.
 *
 * The web/stub path NEVER resolves silently: it opens a visible sponsored-video
 * modal with a real countdown, and only rewards once the timer completes.
 */
export async function playRewardedAd(
  active: AdNetworkRow | undefined,
  opts?: { rewardLabel?: string; note?: string },
): Promise<boolean> {
  // Native Android: always the real AdMob rewarded video. The web countdown
  // modal ("Sponsored Partner Offer") is never shown inside the app.
  if (isNativeApp()) {
    try {
      let unitId =
        active?.network === "admob" ? active.credentials?.rewarded_unit_id?.trim() : undefined;
      if (!unitId) {
        const { data } = await supabase
          .from("ad_networks")
          .select("credentials")
          .eq("network", "admob")
          .maybeSingle();
        unitId = ((data?.credentials ?? {}) as Record<string, string>).rewarded_unit_id?.trim();
      }
      return await showRewardedAdReward(unitId || ADMOB_REWARDED_UNIT_ID);
    } catch {
      return false;
    }
  }
  // Web/PWA: banner inside the countdown modal.
  return await webReward(opts);
}

/** Runs the visible countdown modal with the banner embedded inside it. */
function webReward(opts?: { rewardLabel?: string; note?: string }) {
  if (!hasRewardedAdHost()) return Promise.resolve(false);
  return showRewardedAdModal({
    seconds: STUB_AD_SECONDS,
    rewardLabel: opts?.rewardLabel ?? "Claim reward",
    note: opts?.note,
  });
}

export const STUB_AD_SECONDS = 15;

function stubReward(opts?: { rewardLabel?: string; note?: string }) {
  if (!hasRewardedAdHost()) {
    // No modal mounted (SSR / tests): fail closed rather than silently reward.
    return Promise.resolve(false);
  }
  return showRewardedAdModal({
    seconds: STUB_AD_SECONDS,
    rewardLabel: opts?.rewardLabel ?? "Claim reward",
    note: opts?.note,
  });
}

/** Records one earned ad unlock (one extra scan today). */
export function useClaimAdUnlock() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("grant_ad_unlock");
      if (error) throw error;
      const res = data as any;
      if (!res?.ok) throw new Error(res?.reason === "ad_limit_reached" ? "ad_limit_reached" : "gate_disabled");
      return res as { ok: true; ad_unlocks: number };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["scan-gate"] }),
  });
}

/* ------------------------------------------------------------------ */
/* Ad-funded onboarding scans (one-time, 3 per account, Scalp only)    */
/* ------------------------------------------------------------------ */

/** Trade type the one-time ad-funded onboarding scans are limited to. */
export const ONBOARDING_AD_TRADE_TYPE = "Scalp" as const;

export type OnboardingAdStatus = {
  allowed: number;
  used: number;
  remaining: number;
  credits: number;
};

export function useOnboardingAdStatus(enabled = true) {
  return useQuery({
    queryKey: ["onboarding-ads"],
    enabled,
    staleTime: 10_000,
    queryFn: async (): Promise<OnboardingAdStatus | null> => {
      const { data, error } = await supabase.rpc("onboarding_ad_status");
      if (error) throw error;
      return (data ?? null) as unknown as OnboardingAdStatus | null;
    },
  });
}

/** Converts one watched rewarded ad into one onboarding scan credit-free run. */
export function useConsumeOnboardingAdScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (tradeType: string) => {
      const { data, error } = await supabase.rpc("consume_onboarding_ad_scan", {
        _trade_type: tradeType,
      });
      if (error) throw error;
      const res = data as any;
      if (!res?.ok) throw new Error(res?.reason ?? "onboarding_exhausted");
      return res as { ok: true; step: number; remaining: number };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["onboarding-ads"] });
      qc.invalidateQueries({ queryKey: ["profile", "me"] });
    },
  });
}

/* ------------------------------------------------------------------ */
/* Ad-unlocks for already-graded feed posts                            */
/* ------------------------------------------------------------------ */

export type PostAdUnlockStatus = { day: string; limit: number; used: number; remaining: number };

/** Local calendar day + offset so the daily reset happens at the user's midnight. */
export function localDayArgs() {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    _day: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    _tz_offset_min: -now.getTimezoneOffset(),
  };
}

export function usePostAdUnlockStatus(enabled = true) {
  return useQuery({
    queryKey: ["post-ad-unlocks"],
    enabled,
    staleTime: 10_000,
    queryFn: async (): Promise<PostAdUnlockStatus | null> => {
      const { data, error } = await supabase.rpc("post_ad_unlock_status", localDayArgs());
      if (error) throw error;
      return (data ?? null) as unknown as PostAdUnlockStatus | null;
    },
  });
}

/** Unlocks one already-graded post with a rewarded ad instead of credits. */
export function useClaimPostAdUnlock() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (tradeId: string) => {
      const { data, error } = await supabase.rpc("claim_post_ad_unlock", {
        _trade_id: tradeId,
        ...localDayArgs(),
      });
      if (error) throw error;
      const res = data as any;
      if (!res?.ok) throw new Error(res?.reason ?? "ad_unlock_limit");
      return res as { ok: true; remaining?: number };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["post-ad-unlocks"] });
      qc.invalidateQueries({ queryKey: ["feed", "unlocks"] });
    },
  });
}
