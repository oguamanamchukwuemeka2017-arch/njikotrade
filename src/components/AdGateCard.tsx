import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Lock, PlayCircle, Loader2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useAdNetworks, useClaimAdUnlock, useScanGate, playRewardedAd, STUB_AD_SECONDS } from "@/lib/ads";

/**
 * Daily scan allowance for users with no credits. Shows the counter, and when
 * the allowance runs out, offers a rewarded ad or a credit top-up.
 */
export function AdGateCard() {
  const { data: gate } = useScanGate();
  const { data: networks = [] } = useAdNetworks();
  const claim = useClaimAdUnlock();
  const [watching, setWatching] = useState(false);

  if (!gate || !gate.applies) return null;

  const active = networks.find((n) => n.enabled);
  const total = gate.free_limit + gate.ad_unlocks;
  const used = Math.min(gate.scans_used, total);
  const blocked = gate.remaining <= 0;
  const adsLeft = Math.max(gate.ad_limit - gate.ad_unlocks, 0);

  const watchAd = async () => {
    setWatching(true);
    try {
      const rewarded = await playRewardedAd(active, {
        rewardLabel: "Claim +1 scan",
        note: "Watch the full video to unlock one extra scan today.",
      });
      if (!rewarded) throw new Error("no_reward");
      await claim.mutateAsync();
      toast.success("Unlocked 1 extra scan");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      toast.error(
        msg === "ad_limit_reached"
          ? `You've claimed your ${gate.ad_limit} daily ad scans (${gate.ad_limit}/${gate.ad_limit}). Use credits to scan or wait until tomorrow.`
          : "Ad could not be completed",
      );
    } finally {
      setWatching(false);
    }
  };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex items-center gap-2">
        {blocked ? (
          <Lock className="h-4 w-4 text-warning" />
        ) : (
          <Zap className="h-4 w-4 fill-primary text-primary" />
        )}
        <div className="text-sm font-bold">{blocked ? "Daily free scans used" : "Free scans today"}</div>
        <span className="ml-auto rounded-full border border-border/60 px-2 py-0.5 text-[11px] font-bold">
          Daily: {used}/{total}
        </span>
      </div>
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
        {blocked
          ? adsLeft > 0
            ? `Watch a short ad to unlock one more scan (${adsLeft} left today), or top up credits for unlimited scanning.`
            : `You've claimed your ${gate.ad_limit} daily ad scans (${gate.ad_unlocks}/${gate.ad_limit}). Use credits to scan or wait until tomorrow.`
          : `You have credits at zero, so scans come from your daily allowance. ${adsLeft} ad unlock${adsLeft === 1 ? "" : "s"} available today.`}
      </p>
      <div className="mt-3 flex gap-2">
        {adsLeft > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="flex-1 rounded-full text-[11px]"
            disabled={watching || claim.isPending}
            onClick={watchAd}
          >
            {watching ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Playing ad…
              </>
            ) : (
              <>
                <PlayCircle className="h-3.5 w-3.5" /> Watch Ad to Scan
              </>
            )}
          </Button>
        )}
        <Button asChild size="sm" variant="hero" className="flex-1 rounded-full text-[11px]">
          <Link to="/wallet">Top up credits</Link>
        </Button>
      </div>
      <p className="mt-2 text-[10px] text-muted-foreground">
        Ad scans work for Scalp and Binary only. Single, Swing and Position need credits or Premium.
      </p>
      {watching && (active?.network ?? "stub") === "stub" && (
        <div className="mt-2 text-center text-[10px] text-muted-foreground">
          Test ad — {STUB_AD_SECONDS}s
        </div>
      )}
    </div>
  );
}
