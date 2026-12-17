import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Lock, TrendingUp } from "lucide-react";
import type { DmSafeTradeRef } from "@/lib/dm";
import { cn } from "@/lib/utils";

export function MessageTradeRefCard({
  trade,
  unavailable,
  compact,
  className,
}: {
  trade: DmSafeTradeRef | null | undefined;
  unavailable?: boolean;
  compact?: boolean;
  className?: string;
}) {
  if (!trade && !unavailable) return null;

  if (!trade) {
    return (
      <div
        className={cn(
          "flex items-center gap-2 rounded-xl border border-border/60 bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground",
          className,
        )}
      >
        <Lock className="h-3.5 w-3.5 shrink-0" />
        <span>Referenced community setup is unavailable or unpublished.</span>
      </div>
    );
  }

  return (
    <Link
      to="/"
      search={{ trade: trade.id }}
      className={cn(
        "group flex items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-left transition hover:border-primary/50 hover:bg-primary/10",
        compact && "py-1.5",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
          <TrendingUp className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
            <span className="truncate">{trade.pair}</span>
            {trade.direction && (
              <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold uppercase text-secondary-foreground">
                {trade.direction}
              </span>
            )}
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {trade.timeframe} · {trade.trade_type} · {trade.status}
          </div>
        </div>
      </div>
      <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground transition group-hover:text-primary" />
    </Link>
  );
}
