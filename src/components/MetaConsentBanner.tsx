import { Link, useRouterState } from "@tanstack/react-router";
import { Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  isApprovedPublicPixelPath,
  isMetaTrackingEnabled,
  trackMetaPageView,
  useMarketingConsent,
} from "@/lib/meta-pixel";

/**
 * Non-blocking marketing consent prompt rendered only on approved public web pages of
 * njikotrade.com while marketing consent is unset. Never blocks scans or auth.
 */
export function MetaConsentBanner() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { consent, setConsent, domainAuthorized } = useMarketingConsent();

  if (!domainAuthorized) return null;
  if (!isMetaTrackingEnabled()) return null;
  if (!isApprovedPublicPixelPath(pathname)) return null;
  if (consent !== null) return null;

  return (
    <aside
      aria-label="Marketing privacy preference"
      className="fixed bottom-20 left-1/2 z-40 w-[calc(100%-1.5rem)] max-w-md -translate-x-1/2 rounded-2xl border border-border/80 bg-card/95 p-3.5 shadow-xl backdrop-blur"
    >
      <div className="flex items-start gap-2.5">
        <Shield className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1 space-y-2 text-[11px] leading-relaxed text-muted-foreground">
          <div>
            <span className="font-bold text-foreground">Advertising measurement privacy: </span>
            Allow privacy-filtered conversion measurement cookies on njikotrade.com? No charts, signals, balances, or
            personal details are shared. Change anytime in{" "}
            <Link to="/settings" className="text-primary underline">
              Settings
            </Link>
            .
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 rounded-full text-[11px]"
              onClick={() => setConsent("denied")}
            >
              Decline
            </Button>
            <Button
              type="button"
              size="sm"
              variant="hero"
              className="h-7 rounded-full text-[11px]"
              onClick={() => {
                setConsent("granted");
                trackMetaPageView(pathname);
              }}
            >
              Allow ad cookies
            </Button>
          </div>
        </div>
      </div>
    </aside>
  );
}
