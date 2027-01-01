import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Trophy, Medal, Award, Loader2 } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { CreatorLink } from "@/components/CreatorLink";
import { Button } from "@/components/ui/button";
import { useTopTraders } from "@/lib/feed";
import { avatarFor } from "@/lib/mock";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/leaderboard")({
  head: () => ({
    meta: [
      { title: "Leaderboard · NjikoTrade" },
      { name: "description", content: "Traders ranked by risk-adjusted return — win rate, ROI and max drawdown." },
      { property: "og:title", content: "Leaderboard · NjikoTrade" },
      { property: "og:description", content: "Traders ranked by risk-adjusted return — win rate, ROI and max drawdown." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Leaderboard,
});

const tabs = ["This Week", "This Month", "All-Time"];

function Leaderboard() {
  const [tab, setTab] = useState("This Month");
  const { data, isLoading, isError, refetch } = useTopTraders(50);
  const score = (p: { roi: number | string | null; max_drawdown: number | string | null }) =>
    Number(p.roi) / (1 + Number(p.max_drawdown));
  const ranked = (data ?? []).slice().sort((a, b) => {
    // Qualified traders (10+ settled trades) always rank above unqualified ones.
    const qa = Number(a.settled_trades ?? 0) >= 10 ? 1 : 0;
    const qb = Number(b.settled_trades ?? 0) >= 10 ? 1 : 0;
    if (qa !== qb) return qb - qa;
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return Number(b.win_rate) - Number(a.win_rate);
  });
  return (
    <AppShell
      title="Trader Leaderboard"
      subtitle="Ranked by risk-adjusted return across independently screenshot-verified closed entries only (10+ verified trades). Legacy unverified admin records, user-reported, admin-reviewed overrides, and non-entry scans are excluded."
    >
      <div className="mt-4 flex rounded-full border border-border/60 bg-card p-1 text-xs font-semibold">
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              "flex-1 rounded-full py-2 transition",
              tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground",
            )}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-2">
        {isError ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-dashed border-border/60 bg-card/50 p-3 text-xs text-muted-foreground">
            <span>Couldn't load ranked traders.</span>
            <Button variant="secondary" size="sm" className="rounded-full" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        ) : isLoading ? (
          <div className="flex h-24 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : ranked.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-6 text-center text-xs text-muted-foreground">
            No ranked traders yet. Share settled trades to appear here.
          </div>
        ) : ranked.map((t, i) => {
          const rank = i + 1;
          const Icon = rank === 1 ? Trophy : rank === 2 ? Medal : rank === 3 ? Award : null;
          const roi = Number(t.roi);
          const dd = Number(t.max_drawdown);
          const winRate = Number(t.win_rate);
          const settled = Number(t.settled_trades ?? 0);
          const ranked10 = settled >= 10;
          return (
            <div
              key={t.id}
              className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border border-border/60 bg-card p-3 shadow-[var(--shadow-card)]"
            >
              <div
                className={cn(
                  "grid h-8 w-8 place-items-center rounded-full text-xs font-black",
                  rank === 1 && "bg-primary text-primary-foreground shadow-[var(--shadow-neon)]",
                  rank === 2 && "bg-secondary text-secondary-foreground",
                  rank === 3 && "bg-secondary text-secondary-foreground",
                  rank > 3 && "border border-border/60 bg-background text-muted-foreground",
                )}
              >
                {Icon ? <Icon className="h-4 w-4" /> : rank}
              </div>
              <CreatorLink handle={t.handle}>
                <img
                  src={t.avatar_url || avatarFor(t.handle ?? "")}
                  alt=""
                  className="h-10 w-10 rounded-full border border-border/60"
                />
              </CreatorLink>
              <CreatorLink handle={t.handle} className="block min-w-0">
                <div className="truncate text-sm font-bold">@{t.handle ?? "trader"}</div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {settled} settled · {(t.followers_count ?? 0).toLocaleString()} followers
                </div>
              </CreatorLink>
              <div className="text-right">
                <div className={cn("text-sm font-black", roi >= 0 ? "text-success" : "text-destructive")}>
                  {roi >= 0 ? "+" : ""}{roi.toFixed(1)}%
                </div>
                {ranked10 ? (
                  <div className="text-[10px] text-muted-foreground">
                    W {winRate.toFixed(0)}% · DD {dd.toFixed(1)}%
                  </div>
                ) : (
                  <div className="text-[10px] text-muted-foreground">
                    Not ranked yet ({settled}/10 settled)
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </AppShell>
  );
}