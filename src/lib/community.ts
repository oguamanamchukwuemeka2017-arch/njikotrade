import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type CommunityLinks = {
  whatsapp_url: string | null;
  telegram_url: string | null;
  youtube_url: string | null;
  instagram_url: string | null;
  tiktok_url: string | null;
  x_url: string | null;
  support_whatsapp_url: string | null;
  support_telegram_url: string | null;
};

export const COMMUNITY_FIELDS = [
  "whatsapp_url",
  "telegram_url",
  "youtube_url",
  "instagram_url",
  "tiktok_url",
  "x_url",
  "support_whatsapp_url",
  "support_telegram_url",
] as const;

export const EMPTY_LINKS: CommunityLinks = {
  whatsapp_url: null,
  telegram_url: null,
  youtube_url: null,
  instagram_url: null,
  tiktok_url: null,
  x_url: null,
  support_whatsapp_url: null,
  support_telegram_url: null,
};

/** Admin-managed community/social URLs, cached for the session. */
export function useCommunityLinks() {
  return useQuery({
    queryKey: ["community-links"],
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<CommunityLinks> => {
      const { data, error } = await supabase
        .from("platform_settings")
        .select(COMMUNITY_FIELDS.join(","))
        .eq("id", true)
        .maybeSingle();
      if (error) throw error;
      return { ...EMPTY_LINKS, ...((data ?? {}) as Partial<CommunityLinks>) };
    },
  });
}

/** Opens an external community link in the device browser / new tab. */
export function openExternal(url: string) {
  if (typeof window === "undefined") return;
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Turns a bare phone number / @handle into a usable link. */
export function normalizeSupportLink(kind: "whatsapp" | "telegram", raw: string) {
  const v = raw.trim();
  if (!v || /^https?:\/\//i.test(v)) return v;
  if (kind === "whatsapp") return `https://wa.me/${v.replace(/[^0-9]/g, "")}`;
  return `https://t.me/${v.replace(/^@/, "")}`;
}
