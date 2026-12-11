import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

let mockPathname = "/";
const mockVideosData = [
  {
    id: "v1",
    topic: "Getting Started",
    title: "How to upload your first chart",
    url: "https://youtu.be/dQw4w9WgXcQ",
    duration: "2:15",
    description: "Step-by-step chart scan walkthrough.",
    sort_order: 10,
    created_at: "2026-12-10T10:00:00Z",
  },
  {
    id: "v2",
    topic: "Reading Signals",
    title: "Understanding 5 Entry Gates",
    url: "https://www.youtube.com/watch?v=oHg5SJYRHA0",
    duration: "4:05",
    description: "How gates filter out low-probability trades.",
    sort_order: 20,
    created_at: "2026-12-11T10:00:00Z",
  },
];

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children: React.ReactNode; to: string; [k: string]: any }) =>
    React.createElement("a", { href: to, ...rest }, children),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: mockPathname } }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({ data: mockVideosData, isLoading: false }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() } },
}));

vi.mock("@/lib/session", () => ({
  useMyProfile: () => ({ data: { id: "u1", credits: 250 } }),
  useSession: () => ({ user: { id: "u1" } }),
}));

vi.mock("@/lib/notifications", () => ({
  useNotifications: () => ({ data: [] }),
  useMarkNotificationsRead: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/components/ActiveWatches", () => ({
  ActiveWatches: () => null,
  useActiveWatches: () => ({ data: [] }),
  useWatchDueChime: () => undefined,
}));

vi.mock("@/components/PushPrompt", () => ({ PushPrompt: () => null }));
vi.mock("@/components/OnboardingTour", () => ({ OnboardingTour: () => null }));
vi.mock("@/lib/bonus", () => ({ useSignupBonusClaim: () => undefined }));
vi.mock("@/lib/referral", () => ({ useReferralAttach: () => undefined }));
vi.mock("@/components/FreeTrialBanner", () => ({
  FreeTrialPill: () => null,
  FreeTrialBanner: () => null,
}));

import { AppShell, BOTTOM_TABS, isBottomTabActive } from "@/components/AppShell";
import { VideosPageView } from "@/components/VideosPageContent";
import { VideoLibraryCard } from "@/components/admin/VideoLibraryCard";
import {
  VIDEOS_SEEN_STORAGE_KEY,
  getUnseenVideoIds,
  groupByTopic,
  markVideosSeen,
  readSeenVideosState,
  youtubeEmbed,
  youtubeThumb,
} from "@/lib/tutorials";

describe("Phase 3 six-tab navigation and Videos/Learn experience", () => {
  it("defines exactly six bottom tabs in the required order", () => {
    expect(BOTTOM_TABS.map((t) => t.label)).toEqual([
      "Feed",
      "Scan",
      "Ranks",
      "Wallet",
      "Videos",
      "Profile",
    ]);
    expect(BOTTOM_TABS.map((t) => t.to)).toEqual([
      "/",
      "/scan",
      "/leaderboard",
      "/wallet",
      "/videos",
      "/profile",
    ]);
  });

  it("matches both /videos and /learn as active under the Videos tab without breaking other tabs", () => {
    const videosTab = BOTTOM_TABS.find((t) => t.label === "Videos")!;
    const feedTab = BOTTOM_TABS.find((t) => t.label === "Feed")!;

    expect(isBottomTabActive("/videos", videosTab)).toBe(true);
    expect(isBottomTabActive("/learn", videosTab)).toBe(true);
    expect(isBottomTabActive("/wallet", videosTab)).toBe(false);
    expect(isBottomTabActive("/", feedTab)).toBe(true);
    expect(isBottomTabActive("/videos", feedTab)).toBe(false);
  });

  it("renders six responsive tabs with semantic theme tokens and unread badge on Videos when not active", () => {
    mockPathname = "/";
    const html = renderToStaticMarkup(
      <AppShell title="Feed" unreadVideosOverride={2}>
        <div>Body</div>
      </AppShell>,
    );
    expect(html).toContain("grid-cols-6");
    expect(html).toContain("Feed");
    expect(html).toContain("Scan");
    expect(html).toContain("Ranks");
    expect(html).toContain("Wallet");
    expect(html).toContain("Videos");
    expect(html).toContain("Profile");
    expect(html).toContain('aria-label="Videos (2 new)"');
    expect(html).toContain("bg-background text-foreground");
  });

  it("removes Videos from Settings while preserving /learn and connecting Admin VideoLibraryCard", () => {
    const settingsSrc = readFileSync(new URL("../../routes/settings.tsx", import.meta.url), "utf8");
    expect(settingsSrc).not.toContain("Video tutorials");
    expect(settingsSrc).not.toContain("Help &amp; learning");
    expect(settingsSrc).not.toContain("Help & learning");

    const learnSrc = readFileSync(new URL("../../routes/learn.tsx", import.meta.url), "utf8");
    expect(learnSrc).toContain('createFileRoute("/learn")');
    expect(learnSrc).toContain("VideosPageContent");

    const adminCardHtml = renderToStaticMarkup(<VideoLibraryCard />);
    expect(adminCardHtml).toContain("Video library");
    expect(adminCardHtml).toContain("YouTube tutorials shown on the Videos tab");
    expect(adminCardHtml).toContain("How to upload your first chart");
    expect(adminCardHtml).toContain('href="/videos"');
  });

  it("renders VideosPageView responsively with topic filters, New badge, and YouTube thumbnails", () => {
    const html = renderToStaticMarkup(
      <VideosPageView videos={mockVideosData} unseenIds={new Set(["v2"])} />,
    );
    expect(html).toContain("All (2)");
    expect(html).toContain("Getting Started (1)");
    expect(html).toContain("Reading Signals (1)");
    expect(html).toContain("md:grid-cols-2");
    expect(html).toContain("New");
    expect(html).toContain(youtubeThumb(mockVideosData[0].url)!);
    expect(youtubeEmbed(mockVideosData[0].url)).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0",
    );
    expect(groupByTopic(mockVideosData)).toHaveLength(2);

    const emptyHtml = renderToStaticMarkup(<VideosPageView videos={[]} />);
    expect(emptyHtml).toContain("No tutorials yet");
  });

  it("tracks unread new videos cleanly across visits in browser storage", () => {
    const store = new Map<string, string>();
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
      },
      dispatchEvent,
    });
    vi.stubGlobal(
      "CustomEvent",
      class MockCustomEvent {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
    );

    try {
      expect(getUnseenVideoIds(mockVideosData, readSeenVideosState())).toEqual(["v1", "v2"]);
      markVideosSeen(mockVideosData);
      expect(store.get(VIDEOS_SEEN_STORAGE_KEY)).toBeTruthy();
      expect(getUnseenVideoIds(mockVideosData, readSeenVideosState())).toEqual([]);

      const withNewVideo = [
        ...mockVideosData,
        {
          id: "v3",
          topic: "Trade Management",
          title: "Managing runners",
          url: "https://youtu.be/abcdefghijk",
          duration: "3:10",
          description: null,
          sort_order: 30,
          created_at: new Date(Date.now() + 60_000).toISOString(),
        },
      ];
      expect(getUnseenVideoIds(withNewVideo, readSeenVideosState())).toEqual(["v3"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
