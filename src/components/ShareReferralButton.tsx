import { useState } from "react";
import { toast } from "sonner";
import { Gift, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { referralLinkFor, REFERRED_REWARD, REFERRER_REWARD } from "@/lib/referral";
import { cn } from "@/lib/utils";

/**
 * Shares (or copies) the signed-in trader's personal invite link.
 */
export function ShareReferralButton({
  handle,
  className,
  variant = "neon",
  label = "Share referral link",
}: {
  handle: string;
  className?: string;
  variant?: "neon" | "hero" | "outline" | "ghost";
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const url = referralLinkFor(handle);
  const text = `Join me on NjikoTrade — AI-graded trade setups. Sign up with my link and get ${REFERRED_REWARD} bonus credits after your first scan.`;

  const share = async () => {
    setBusy(true);
    try {
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ title: "NjikoTrade invite", text, url });
      } else {
        await navigator.clipboard.writeText(`${text}\n${url}`);
        toast.success("Referral link copied");
      }
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") {
        try {
          await navigator.clipboard.writeText(url);
          toast.success("Referral link copied");
        } catch {
          toast.error("Could not share your link");
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant={variant}
      className={cn("rounded-full", className)}
      disabled={busy}
      onClick={() => void share()}
      title={`You earn ${REFERRER_REWARD} CR after each invitee's first scan`}
    >
      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Gift className="mr-2 h-4 w-4" />}
      {label}
    </Button>
  );
}