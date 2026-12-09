import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSession } from "@/lib/session";

export type SocialPlatform = "youtube" | "instagram" | "twitter" | "tiktok";

// YouTube verification is temporarily paused (Google OAuth credentials not configured).
export const SOCIAL_TASKS: {
  platform: SocialPlatform;
  label: string;
  reward: number;
  verified: boolean;
}[] = [
  { platform: "instagram", label: "Instagram", reward: 2, verified: false },
  { platform: "twitter", label: "Twitter / X", reward: 2, verified: false },
  { platform: "tiktok", label: "TikTok", reward: 2, verified: false },
];

export const SOCIAL_TASK_TOTAL = SOCIAL_TASKS.reduce((sum, t) => sum + t.reward, 0); // 6 CR

export const SELF_REPORT_PLATFORMS: SocialPlatform[] = ["instagram", "twitter", "tiktok"];

/** Admin-managed profile links — read by everyone, edited only in the admin panel. */
export function useSocialLinks() {
  return useQuery({
    queryKey: ["social_links"],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("social_links").select("platform, url, channel_id");
      if (error) throw error;
      return data ?? [];
    },
  });
}

export function useMySocialClaims() {
  const session = useSession();
  return useQuery({
    queryKey: ["social_task_claims", session?.user.id],
    enabled: !!session,
    queryFn: async () => {
      const { data, error } = await supabase.from("social_task_claims").select("platform, amount");
      if (error) throw error;
      return data ?? [];
    },
  });
}
