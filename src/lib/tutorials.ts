import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type Tutorial = {
  id: string;
  topic: string;
  title: string;
  url: string;
  duration: string | null;
  description: string | null;
  sort_order: number;
};

/** Suggested categories — admins can type any other value too. */
export const TUTORIAL_TOPICS = [
  "Getting Started",
  "Reading Signals",
  "Account Setup",
  "Understanding Gates",
  "Trade Management",
  "Credits & Wallet",
] as const;

/** Pulls the 11-char video id out of any common YouTube URL shape. */
export function youtubeId(url: string): string | null {
  if (!url) return null;
  const patterns = [
    /(?:youtube\.com\/watch\?[^#]*v=)([A-Za-z0-9_-]{11})/,
    /(?:youtu\.be\/)([A-Za-z0-9_-]{11})/,
    /(?:youtube\.com\/(?:embed|shorts|live)\/)([A-Za-z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return /^[A-Za-z0-9_-]{11}$/.test(url.trim()) ? url.trim() : null;
}

export function youtubeThumb(url: string): string | null {
  const id = youtubeId(url);
  return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : null;
}

export function youtubeEmbed(url: string): string | null {
  const id = youtubeId(url);
  return id ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0` : null;
}

async function fetchTutorials(): Promise<Tutorial[]> {
  const { data, error } = await supabase
    .from("tutorial_links")
    .select("id,topic,title,url,duration,description,sort_order")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as Tutorial[];
}

export function useTutorials() {
  return useQuery({ queryKey: ["tutorial-links"], queryFn: fetchTutorials, staleTime: 60_000 });
}

/** Groups tutorials by topic, preserving admin-defined order. */
export function groupByTopic(items: Tutorial[]): Array<{ topic: string; items: Tutorial[] }> {
  const map = new Map<string, Tutorial[]>();
  for (const t of items) {
    const key = t.topic?.trim() || "General";
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(t);
  }
  return [...map.entries()].map(([topic, list]) => ({ topic, items: list }));
}
