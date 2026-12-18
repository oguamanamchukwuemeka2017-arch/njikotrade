import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Lock, TrendingUp, X } from "lucide-react";
import type { DmSafeTradeRef } from "@/lib/dm";
import { cn } from "@/lib/utils";

function formatRefPostingDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

export function MessageTradeRefCard({
  trade,
  unavailable,
  compact,
  onRemove,
  className,
}: {
  trade: DmSafeTradeRef | null | undefined;
  unavailable?: boolean;
  compact?: boolean;
  onRemove?: () => void;
  className?: string;
}) {
  if (!trade && !unavailable) return null;

  if (!trade) {
    return (
      <div
        className={cn(
          "flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground",
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="break-words">Referenced setup unavailable</span>
        </span>
        {onRemove && (
          <button
            type="button"
            aria-label="Remove referenced trade"
            onClick={onRemove}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-background/60 hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }

  const postedDate = formatRefPostingDate(trade.created_at);
  const detailsLine = (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-foreground">
        <span className="truncate">{trade.pair}</span>
        {trade.direction && (
          <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold uppercase text-secondary-foreground">
            {trade.direction}
          </span>
        )}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
        <span>{trade.timeframe}</span>
        <span>·</span>
        <span>{trade.trade_type}</span>
        <span>·</span>
        <span>{trade.status}</span>
        {postedDate && (
          <>
            <span>·</span>
            <span>{postedDate}</span>
          </>
        )}
      </div>
    </div>
  );

  if (onRemove) {
    return (
      <div
        className={cn(
          "flex items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-left",
          compact && "py-1.5",
          className,
        )}
      >
        <Link
          to="/"
          search={{ trade: trade.id }}
          className="group flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
            <TrendingUp className="h-3.5 w-3.5" />
          </div>
          {detailsLine}
          <span className="hidden shrink-0 items-center gap-0.5 text-[10px] font-semibold text-primary sm:inline-flex">
            View original setup
            <ArrowUpRight className="h-3 w-3" />
          </span>
        </Link>
        <button
          type="button"
          aria-label="Remove referenced trade"
          onClick={onRemove}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-background/70 hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <Link
      to="/"
      search={{ trade: trade.id }}
      className={cn(
        "group block rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-left transition hover:border-primary/50 hover:bg-primary/10",
        compact && "py-1.5",
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
          <TrendingUp className="h-3.5 w-3.5" />
        </div>
        {detailsLine}
      </div>
      <div className="mt-1.5 flex items-center justify-end gap-1 text-[10px] font-semibold text-primary group-hover:underline">
        <span>View original setup</span>
        <ArrowUpRight className="h-3 w-3 shrink-0" />
      </div>
    </Link>
  );
}
