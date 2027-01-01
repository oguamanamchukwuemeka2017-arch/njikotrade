import { useRouterState } from "@tanstack/react-router";
import { GuidedFirstScanCard } from "@/components/GuidedFirstScanCard";

/**
 * Replaces the legacy 6-step generic modal tour with the non-blocking
 * GuidedFirstScanCard on the main feed (`/`), never interrupting deep links,
 * notification targets, shared trade views, or completed scanners.
 */
export function OnboardingTour() {
  const location = useRouterState({
    select: (s) => ({
      pathname: s.location.pathname,
      searchStr: s.location.searchStr ?? "",
    }),
  });

  if (location.pathname !== "/") return null;
  if (location.searchStr && /(?:^|[?&])trade=/.test(location.searchStr)) return null;

  return <GuidedFirstScanCard surface="feed" className="mx-4 mt-3" />;
}
