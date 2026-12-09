import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { PlayCircle, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  useAdNetworks,
  useOnboardingAdStatus,
  useConsumeOnboardingAdScan,
  playRewardedAd,
  STUB_AD_SECONDS,
  ONBOARDING_AD_TRADE_TYPE,
} from "@/lib/ads";
import { useMyProfile } from "@/lib/session";

/**
 * One-time ad-funded onboarding allowance: new accounts watch one rewarded ad
 * per scan for their first three Scalp scans. Not daily, not renewable — once
 * the three are spent the user tops up credits like everyone else.
 */
export function OnboardingAdCard({
  tradeType,
  onUseScalp,
}: {
  tradeType: string;
  onUseScalp: () => void;
}) {
  const { data: profile } = useMyProfile();
  const { data: status } = useOnboardingAdStatus();
  const { data: networks = [] } = useAdNetworks();
  const consume = useConsumeOnboardingAdScan();
  const [watching, setWatching] = useState(false);

  const credits = profile?.credits ?? 0;
  const freeScans = Number(profile?.free_scans_remaining ?? 0);
  if (!status || status.allowed <= 0) return null;
  // Paying users and users holding an unspent run don't need the prompt.
  if (credits > 0 || freeScans > 0) return null;

  const exhausted = status.remaining <= 0;
  const isScalp = tradeType.toLowerCase() === ONBOARDING_AD_TRADE_TYPE.toLowerCase();
  const active = networks.find((n) => n.enabled);

  const watchAd = async () => {
    setWatching(true);
    try {
      const rewarded = await playRewardedAd(active, {
        rewardLabel: "Claim free scan",
        note: "Watch the full video to unlock one free Scalp scan.",
      });
      if (!rewarded) throw new Error("no_reward");
      const res = await consume.mutateAsync(ONBOARDING_AD_TRADE_TYPE);
      toast.success(`Scan ${res.step} of ${status.allowed} unlocked`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "onboarding_exhausted") toast.error("Your 3 ad-funded scans are used up");
      else if (msg === "scalp_only") toast.error("Ad-funded scans cover Scalp setups only");
      else toast.error("Ad didn't complete — please try again");
    } finally {
      setWatching(false);
    }
  };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-bold">
          {exhausted ? "Free onboarding scans used" : "Welcome — 3 ad-funded scans"}
        </h3>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
        {exhausted
          ? "You've used all 3 one-time ad-funded scans. Top up credits to keep scanning."
          : `Watch one short ad per scan for your first ${status.allowed} Scalp scans — ${status.remaining} left. One-time only, it doesn't reset daily.`}
      </p>
      <div className="mt-3 flex gap-2">
        {!exhausted &&
          (isScalp ? (
            <Button
              size="sm"
              variant="outline"
              className="flex-1 rounded-full text-[11px]"
              disabled={watching || consume.isPending}
              onClick={watchAd}
            >
              {watching ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Playing ad…
                </>
              ) : (
                <>
                  <PlayCircle className="h-3.5 w-3.5" /> Watch ad (+1 scan)
                </>
              )}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="flex-1 rounded-full text-[11px]"
              onClick={onUseScalp}
            >
              Switch to Scalp to use it
            </Button>
          ))}
        <Button asChild size="sm" variant="hero" className="flex-1 rounded-full text-[11px]">
          <Link to="/wallet">Top up credits</Link>
        </Button>
      </div>
      {watching && (active?.network ?? "stub") === "stub" && (
        <div className="mt-2 text-center text-[10px] text-muted-foreground">
          Test ad — {STUB_AD_SECONDS}s
        </div>
      )}
    </div>
  );
}
