import { useState } from "react";
import { ChevronLeft, ChevronRight, ClipboardList, Loader2, Play, Sparkles } from "lucide-react";
import { TradeCard } from "@/components/TradeCard";
import { Button } from "@/components/ui/button";
import {
  classifyUnreportedSetup,
  UNREPORTED_SETUPS_PAGE_SIZE,
  useUnreportedSetups,
  type UnreportedSetupFilter,
} from "@/lib/unreported-setups";
import type { Creator } from "@/lib/feed";
import { cn } from "@/lib/utils";

function formatPublishedDate(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  return dt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function UnreportedSetupsSection({ creator }: { creator: Creator }) {
  const [filter, setFilter] = useState<UnreportedSetupFilter>("all");
  const [page, setPage] = useState(0);

  const query = useUnreportedSetups({
    userId: creator.id,
    filter,
    page,
    pageSize: UNREPORTED_SETUPS_PAGE_SIZE,
  });

  const data = query.data;
  const items = data?.items ?? [];
  const currentPage = data?.page ?? page;
  const totalPages = data?.totalPages ?? 1;

  const selectFilter = (next: UnreportedSetupFilter) => {
    setFilter(next);
    setPage(0);
  };

  const tabs: Array<{ key: UnreportedSetupFilter; label: string; count?: number }> = [
    { key: "all", label: "All unreported", count: data?.allCount },
    { key: "awaiting", label: "Awaiting outcome", count: data?.awaitingCount },
    { key: "running", label: "Still Running", count: data?.runningCount },
  ];

  return (
    <section aria-label="My Unreported Setups" className="mt-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-bold">My Unreported Setups</h2>
        </div>
        {typeof data?.allCount === "number" && (
          <span className="rounded-full border border-border/60 bg-card px-2 py-0.5 text-[10px] font-bold tabular-nums text-muted-foreground">
            {data.allCount} open
          </span>
        )}
      </div>

      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
        Optional accountability list for your shared setups awaiting an outcome or marked{" "}
        <span className="font-semibold text-foreground">Still Running</span>. Unfilled or
        unreported setups are never classified as losses.
      </p>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => selectFilter(tab.key)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold transition",
              filter === tab.key
                ? "border-primary bg-primary/15 text-primary"
                : "border-border/60 bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            <span>{tab.label}</span>
            {typeof tab.count === "number" && (
              <span className="rounded-full bg-background/70 px-1.5 py-0.2 text-[10px] font-bold tabular-nums">
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="mt-3 space-y-3">
        {query.isLoading ? (
          <div className="flex h-20 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : query.isError ? (
          <div className="rounded-2xl border border-dashed border-destructive/40 bg-destructive/5 p-4 text-center text-xs text-destructive">
            <p>Could not load unreported setups right now.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2 rounded-full"
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card/50 p-5 text-center text-xs text-muted-foreground">
            {filter === "running"
              ? "No shared setups are marked Still Running right now."
              : filter === "awaiting"
                ? "No shared setups are waiting for an entry or outcome."
                : "All caught up — you have no shared setups awaiting an outcome."}
          </div>
        ) : (
          items.map((trade) => {
            const info = classifyUnreportedSetup(trade);
            return (
              <div key={trade.id} className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-card/80 px-3 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold",
                        info.isConfirmedExecuted
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "border-border/70 bg-muted/60 text-muted-foreground",
                      )}
                    >
                      {info.isConfirmedExecuted ? (
                        <Play className="h-2.5 w-2.5" />
                      ) : (
                        <Sparkles className="h-2.5 w-2.5" />
                      )}
                      {info.classificationLabel}
                    </span>
                    <span className="font-bold text-foreground">{info.instrumentLabel}</span>
                    {info.directionLabel && (
                      <span
                        className={cn(
                          "font-black",
                          info.directionLabel === "BUY" ? "text-success" : "text-destructive",
                        )}
                      >
                        {info.directionLabel}
                      </span>
                    )}
                    <span className="text-muted-foreground">· {info.orderTypeLabel}</span>
                  </div>
                  <span className="text-[10px] text-muted-foreground">
                    Published {formatPublishedDate(info.publishedAtIso)}
                  </span>
                </div>

                <TradeCard
                  trade={trade}
                  creator={creator}
                  isUnlocked
                  showDownload
                  isShared
                />
              </div>
            );
          })
        )}
      </div>

      {!query.isLoading && !query.isError && totalPages > 1 && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-card px-3 py-2 text-xs">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={currentPage <= 0 || query.isFetching}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="h-8 gap-1 rounded-full px-2.5 text-[11px]"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Previous
          </Button>
          <span className="text-[11px] font-semibold tabular-nums text-muted-foreground">
            Page {currentPage + 1} of {totalPages}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={currentPage + 1 >= totalPages || query.isFetching}
            onClick={() => setPage((p) => p + 1)}
            className="h-8 gap-1 rounded-full px-2.5 text-[11px]"
          >
            Next <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
    </section>
  );
}
