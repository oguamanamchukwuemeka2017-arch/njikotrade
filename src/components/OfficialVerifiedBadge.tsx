import { BadgeCheck } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Gold verification badge reserved exclusively for authorized official NjikoTrade accounts
 * (`profiles.is_official === true`).
 */
export function OfficialVerifiedBadge({
  showLabel = false,
  className,
}: {
  showLabel?: boolean;
  className?: string;
}) {
  if (!showLabel) {
    return (
      <span
        aria-label="Verified NjikoTrade Official account"
        title="Verified NjikoTrade Official account"
        className={cn("inline-flex shrink-0 items-center text-amber-400", className)}
      >
        <BadgeCheck className="h-4 w-4 fill-amber-400/20 text-amber-400" />
      </span>
    );
  }

  return (
    <span
      aria-label="Verified NjikoTrade Official account"
      title="Verified NjikoTrade Official account"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/45 bg-amber-400/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-300",
        className,
      )}
    >
      <BadgeCheck className="h-3 w-3 shrink-0 fill-amber-400/25 text-amber-400" />
      Official
    </span>
  );
}
