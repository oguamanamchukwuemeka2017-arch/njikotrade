import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/*  AdminCardErrorBoundary                                                    */
/* -------------------------------------------------------------------------- */

interface AdminCardErrorBoundaryProps {
  title?: string;
  children: ReactNode;
  className?: string;
}

interface AdminCardErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

/**
 * Recoverable error boundary for individual admin cards/panels.
 * Prevents a single card render error from taking down the entire admin console.
 */
export class AdminCardErrorBoundary extends Component<
  AdminCardErrorBoundaryProps,
  AdminCardErrorBoundaryState
> {
  state: AdminCardErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  static getDerivedStateFromError(error: Error): AdminCardErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[AdminCardErrorBoundary]", this.props.title ?? "AdminCard", error, info);
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className={cn(
            "rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-xs text-foreground",
            this.props.className,
          )}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <div className="min-w-0 space-y-1">
                <div className="font-bold text-destructive">
                  {this.props.title ? `${this.props.title} failed to render` : "Section failed to render"}
                </div>
                {this.state.errorMessage && (
                  <p className="break-words text-[11px] text-muted-foreground">
                    {this.state.errorMessage}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-[11px] font-semibold text-foreground transition-colors hover:border-primary/50"
            >
              <RefreshCw className="h-3 w-3" />
              Try again
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

/* -------------------------------------------------------------------------- */
/*  AdminQueryErrorBanner                                                     */
/* -------------------------------------------------------------------------- */

export interface AdminQueryErrorBannerProps {
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
  title?: string;
  className?: string;
}

/**
 * Inline error banner for failed admin queries with an optional Retry button.
 */
export function AdminQueryErrorBanner({
  message,
  onRetry,
  retrying = false,
  title = "Unable to load data",
  className,
}: AdminQueryErrorBannerProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs",
        className,
      )}
    >
      <div className="flex items-start gap-2 min-w-0">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
        <div className="min-w-0">
          <div className="font-semibold text-destructive">{title}</div>
          <div className="break-words text-[11px] text-muted-foreground">{message}</div>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border/60 bg-card px-2.5 py-1 text-[11px] font-semibold text-foreground transition-colors hover:border-primary/50 disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3 w-3", retrying && "animate-spin")} />
          {retrying ? "Retrying…" : "Retry"}
        </button>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  AdminSubNav                                                               */
/* -------------------------------------------------------------------------- */

export interface AdminSubNavItem<T extends string = string> {
  id: T;
  label: string;
  badge?: string | number;
}

export interface AdminSubNavProps<T extends string = string> {
  items: readonly AdminSubNavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Responsive pill sub-navigation bar for multi-tab admin sections.
 */
export function AdminSubNav<T extends string = string>({
  items,
  activeId,
  onSelect,
  ariaLabel = "Section sub-navigation",
  className,
}: AdminSubNavProps<T>) {
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "flex items-center gap-1.5 overflow-x-auto scroll-smooth snap-x rounded-2xl border border-border/60 bg-card p-1.5 touch-pan-x",
        className,
      )}
    >
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onSelect(item.id)}
            className={cn(
              "inline-flex min-h-[36px] shrink-0 snap-start items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors",
              active
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-transparent text-muted-foreground hover:bg-background/60 hover:text-foreground",
            )}
          >
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== null && item.badge !== "" && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none",
                  active
                    ? "bg-primary/20 text-primary"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

/* -------------------------------------------------------------------------- */
/*  AdminStatusBadge                                                          */
/* -------------------------------------------------------------------------- */

export type AdminStatusTone =
  | "neutral"
  | "success"
  | "warning"
  | "danger"
  | "info";

const TONE_CLASSES: Record<AdminStatusTone, string> = {
  neutral: "border-border/60 bg-muted/60 text-muted-foreground",
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-500",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-500",
  danger: "border-destructive/40 bg-destructive/10 text-destructive",
  info: "border-primary/40 bg-primary/10 text-primary",
};

const AUTO_STATUS_TONE: Record<string, AdminStatusTone> = {
  active: "success",
  paid: "success",
  approved: "success",
  verified: "success",
  resolved: "success",
  sent: "success",
  completed: "success",
  confirmed: "success",
  pending: "warning",
  pending_review: "warning",
  scheduled: "warning",
  queued: "warning",
  paused: "warning",
  acknowledged: "warning",
  warning: "warning",
  unreviewed: "warning",
  overdue: "danger",
  failed: "danger",
  rejected: "danger",
  critical: "danger",
  open: "danger",
  draft: "neutral",
  archived: "neutral",
  cancelled: "neutral",
  void: "neutral",
  skipped: "neutral",
  info: "info",
};

export interface AdminStatusBadgeProps {
  status: string;
  label?: string;
  tone?: AdminStatusTone;
  className?: string;
}

/**
 * Consistent status pill for admin tables, alerts, campaigns, and finance rows.
 */
export function AdminStatusBadge({
  status,
  label,
  tone,
  className,
}: AdminStatusBadgeProps) {
  const normalized = status.toLowerCase().trim();
  const resolvedTone = tone ?? AUTO_STATUS_TONE[normalized] ?? "neutral";
  const displayLabel = label ?? status.replace(/_/g, " ");

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider",
        TONE_CLASSES[resolvedTone],
        className,
      )}
    >
      {displayLabel}
    </span>
  );
}
