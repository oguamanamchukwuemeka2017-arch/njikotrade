import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { attachReferral } from "@/lib/referral.functions";
import { useMyProfile, useSession } from "@/lib/session";

const REF_KEY = "njiko:ref";

export const REFERRER_REWARD = 5;
export const REFERRED_REWARD = 50;

export function referralLinkFor(handle: string) {
  const clean = (handle ?? "").replace(/^@/, "").trim();
  const origin = typeof window !== "undefined" ? window.location.origin : "https://njikotrade.com";
  return `${origin}/ref/${clean}`;
}

export function storePendingReferral(code: string) {
  try {
    window.localStorage.setItem(REF_KEY, code.replace(/^@/, "").trim());
  } catch {
    /* private mode — referral simply won't stick */
  }
}

function readPendingReferral() {
  try {
    return window.localStorage.getItem(REF_KEY);
  } catch {
    return null;
  }
}

function clearPendingReferral() {
  try {
    window.localStorage.removeItem(REF_KEY);
  } catch {
    /* noop */
  }
}

/**
 * Attaches a stored referral code once the new account exists. Runs quietly;
 * accounts that already existed simply get nothing.
 */
export function useReferralAttach() {
  const session = useSession();
  const { data: profile } = useMyProfile();
  const qc = useQueryClient();
  const attempted = useRef(false);

  useEffect(() => {
    if (!session || !profile || attempted.current) return;
    if (profile.referred_by) {
      clearPendingReferral();
      return;
    }
    const code = readPendingReferral();
    if (!code) return;
    attempted.current = true;

    (async () => {
      try {
        const res = await attachReferral({ data: { code } });
        clearPendingReferral();
        if (res.attached) {
          qc.invalidateQueries({ queryKey: ["profile", "me"] });
          qc.invalidateQueries({ queryKey: ["follows"] });
          toast.success(`You joined via @${code}`, {
            description: `Complete your first scan to unlock ${REFERRED_REWARD} bonus credits.`,
          });
        }
      } catch {
        attempted.current = false;
      }
    })();
  }, [session, profile, qc]);
}

export type ReferralRow = {
  id: string;
  status: string;
  referrer_reward: number;
  referred_reward: number;
  created_at: string;
  paid_at: string | null;
  referred_user_id: string;
  handle: string;
};

/** People the signed-in user referred, with reward state. */
export function useMyReferrals() {
  const session = useSession();
  return useQuery({
    queryKey: ["referrals", "mine", session?.user.id],
    enabled: !!session,
    queryFn: async (): Promise<ReferralRow[]> => {
      const { data, error } = await supabase
        .from("referrals")
        .select("id,status,referrer_reward,referred_reward,created_at,paid_at,referred_user_id")
        .eq("referrer_id", session!.user.id)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      const rows = data ?? [];
      if (rows.length === 0) return [];
      const { data: people } = await supabase
        .from("profiles_public")
        .select("id,handle")
        .in("id", rows.map((r) => r.referred_user_id));
      const byId = new Map((people ?? []).map((p: any) => [p.id as string, p.handle as string]));
      return rows.map((r) => ({ ...r, handle: byId.get(r.referred_user_id) ?? "trader" }));
    },
  });
}