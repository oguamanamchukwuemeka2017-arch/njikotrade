import { Link } from "@tanstack/react-router";
import { AlertCircle, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FeedTrade } from "@/lib/feed";

export function FocusedTradeStatusBanner({
  targetTradeId,
  hasTargetInFeed,
  focusedLoading,
  focusedError,
  focusedResolvedTrade,
  focusedUnavailable,
  hasSession,
  onRetry,
  onClear,
}: {
  targetTradeId: string | undefined;
  hasTargetInFeed: boolean;
  focusedLoading: boolean;
  focusedError: boolean;
  focusedResolvedTrade: FeedTrade | null;
  focusedUnavailable: boolean;
  hasSession: boolean;
  onRetry: () => void;
  onClear: () => void;
}) {
  if (!targetTradeId) return null;

  return (
    <>
      {!hasTargetInFeed && focusedLoading && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-primary/40 bg-primary/5 px-4 py-3 text-xs text-foreground">
          <span className="flex items-center gap-2 font-medium">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            Opening referenced trade setup…
          </span>
        </div>
      )}
      {!hasTargetInFeed && focusedError && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-xs">
          <div className="flex items-center gap-2 font-bold text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            Couldn't open the referenced trade setup
          </div>
          <p className="mt-1 text-muted-foreground">
            The connection timed out or the post could not be retrieved right now.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="neon" size="sm" className="rounded-full" onClick={onRetry}>
              Retry
            </Button>
            <Button variant="ghost" size="sm" className="rounded-full" onClick={onClear}>
              Show full Feed
            </Button>
          </div>
        </div>
      )}
      {focusedUnavailable && (
        <div className="rounded-2xl border border-border/60 bg-card p-4 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-foreground">
              <AlertCircle className="h-4 w-4 shrink-0 text-warning" />
              Referenced setup unavailable
            </div>
            <button
              type="button"
              aria-label="Dismiss unavailable setup notice"
              onClick={onClear}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-1 text-muted-foreground">
            This post may have been deleted, unpublished, or marked private by its creator.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {hasSession && (
              <Link
                to="/profile"
                className="inline-flex items-center rounded-full border border-primary/40 bg-primary/10 px-3 py-1.5 text-[11px] font-bold text-primary"
              >
                View my unreported setups
              </Link>
            )}
            <Button variant="ghost" size="sm" className="rounded-full" onClick={onClear}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
      {focusedResolvedTrade && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-[11px]">
          <span className="font-semibold text-primary">
            Focused setup · {focusedResolvedTrade.pair} {focusedResolvedTrade.timeframe}
          </span>
          <button
            type="button"
            onClick={onClear}
            className="font-bold text-muted-foreground hover:text-foreground"
          >
            Clear focus
          </button>
        </div>
      )}
    </>
  );
}
