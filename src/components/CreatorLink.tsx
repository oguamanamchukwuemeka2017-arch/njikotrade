import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";

/**
 * Wraps a creator's name/handle/avatar so tapping it opens their public
 * profile (standard social behaviour). Falls back to a plain span when the
 * creator has no handle yet.
 */
export function CreatorLink({
  handle,
  className,
  children,
}: {
  handle?: string | null;
  className?: string;
  children: ReactNode;
}) {
  const clean = (handle ?? "").replace(/^@/, "").trim();
  if (!clean) return <span className={className}>{children}</span>;
  return (
    <Link
      to="/u/$handle"
      params={{ handle: clean }}
      onClick={(e) => e.stopPropagation()}
      className={cn("min-w-0 transition hover:opacity-80", className)}
    >
      {children}
    </Link>
  );
}
