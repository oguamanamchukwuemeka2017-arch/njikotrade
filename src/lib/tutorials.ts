import { useEffect, useState } from "react";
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
  created_at?: string;
  updated_at?: string;
};

export const VIDEOS_SEEN_STORAGE_KEY = "njiko_videos_seen_v1";
export const VIDEOS_SEEN_EVENT = "njiko:videos-seen";

export type SeenVideosState = {
  seenIds: string[];
  lastSeenAt: string | null;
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
    .select("id,topic,title,url,duration,description,sort_order,created_at,updated_at")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as Tutorial[];
}

export function useTutorials() {
  return useQuery({ queryKey: ["tutorial-links"], queryFn: fetchTutorials, staleTime: 60_000 });
}

export function readSeenVideosState(): SeenVideosState {
  if (typeof window === "undefined") return { seenIds: [], lastSeenAt: null };
  try {
    const raw = window.localStorage.getItem(VIDEOS_SEEN_STORAGE_KEY);
    if (!raw) return { seenIds: [], lastSeenAt: null };
    const parsed = JSON.parse(raw) as Partial<SeenVideosState>;
    const seenIds = Array.isArray(parsed.seenIds)
      ? parsed.seenIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
    const lastSeenAt = typeof parsed.lastSeenAt === "string" && parsed.lastSeenAt ? parsed.lastSeenAt : null;
    return { seenIds, lastSeenAt };
  } catch {
    return { seenIds: [], lastSeenAt: null };
  }
}

/**
 * Returns IDs of videos not yet seen by this browser/device.
 * If a video was seen explicitly by ID OR created at/before `lastSeenAt`, it counts as seen.
 */
export function getUnseenVideoIds(
  videos: Array<Pick<Tutorial, "id" | "created_at">>,
  state: SeenVideosState,
): string[] {
  if (!videos.length) return [];
  const seenSet = new Set(state.seenIds);
  const lastSeenMs = state.lastSeenAt ? Date.parse(state.lastSeenAt) : Number.NaN;
  return videos
    .filter((v) => {
      if (seenSet.has(v.id)) return false;
      if (Number.isFinite(lastSeenMs) && v.created_at) {
        const createdMs = Date.parse(v.created_at);
        if (Number.isFinite(createdMs) && createdMs <= lastSeenMs) return false;
      }
      return true;
    })
    .map((v) => v.id);
}

/** Marks all currently loaded videos as seen so the bottom-nav unread indicator clears cleanly. */
export function markVideosSeen(videos: Array<Pick<Tutorial, "id" | "created_at">>): void {
  if (typeof window === "undefined" || !videos.length) return;
  try {
    const prev = readSeenVideosState();
    const merged = Array.from(new Set([...prev.seenIds, ...videos.map((v) => v.id)])).slice(-500);
    const maxCreatedMs = videos.reduce((acc, v) => {
      const ms = v.created_at ? Date.parse(v.created_at) : Number.NaN;
      return Number.isFinite(ms) && ms > acc ? ms : acc;
    }, prev.lastSeenAt ? Date.parse(prev.lastSeenAt) || 0 : 0);
    const next: SeenVideosState = {
      seenIds: merged,
      lastSeenAt: new Date(Math.max(maxCreatedMs, Date.now())).toISOString(),
    };
    window.localStorage.setItem(VIDEOS_SEEN_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(VIDEOS_SEEN_EVENT));
  } catch {
    /* ignore storage failures */
  }
}

/** Returns unread video count after client mount (0 during SSR to avoid hydration mismatches). */
export function useUnreadVideoCount(): number {
  const { data: videos = [] } = useTutorials();
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    const sync = () => setUnread(getUnseenVideoIds(videos, readSeenVideosState()).length);
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener(VIDEOS_SEEN_EVENT, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(VIDEOS_SEEN_EVENT, sync);
    };
  }, [videos]);

  return unread;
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
