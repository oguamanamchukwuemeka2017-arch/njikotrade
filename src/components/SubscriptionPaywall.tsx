import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Crown, Lock, Wallet } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { PremiumSubscriptionCard } from "@/components/PremiumSubscriptionCard";
import { CryptoSubscriptionCheckout } from "@/components/CryptoSubscriptionCheckout";
import { useWalletCurrency } from "@/lib/currency";
import { type PlanId } from "@/lib/payments/packs";
import { cn } from "@/lib/utils";

/**
 * Inline Subscription Paywall shown on /scan after the 3rd free scan is used
 * (or when a repeat device is ineligible for free scans) and the user lacks an
 * active paid entitlement. Reuses PremiumSubscriptionCard verbatim so plan prices,
 * currencies, and checkout flows never drift.
 */
export function SubscriptionPaywallCard({
  headline = "Unlock unlimited daily AI scans",
  description = "You have used all 3 free onboarding scans. Choose a subscription plan below or fund your wallet to continue scanning.",
  ineligible = false,
  className,
}: {
  headline?: string;
  description?: string;
  ineligible?: boolean;
  className?: string;
}) {
  const { currency, setCurrency } = useWalletCurrency();
  const [cryptoCheckout, setCryptoCheckout] = useState<PlanId | null>(null);

  return (
    <div className={cn("space-y-3", className)}>
      <div className="rounded-2xl border border-primary/40 bg-card p-4 text-foreground shadow-sm">
        <div className="flex items-start gap-2.5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary">
            {ineligible ? <Lock className="h-4 w-4" /> : <Crown className="h-4 w-4" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-bold text-foreground">{headline}</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
          </div>
        </div>
      </div>

      <PremiumSubscriptionCard
        currency={currency}
        onCurrencyChange={setCurrency}
        onCryptoCheckout={(planId) => setCryptoCheckout(planId)}
      />

      <Button asChild variant="outline" size="sm" className="w-full rounded-full">
        <Link to="/wallet">
          <Wallet className="h-3.5 w-3.5" /> Or buy a credit pack in Wallet
        </Link>
      </Button>

      <CryptoSubscriptionCheckout planId={cryptoCheckout} onClose={() => setCryptoCheckout(null)} />
    </div>
  );
}

/** Bottom-sheet paywall modal triggered on scan #4 or from the post-scan-3 upgrade CTA. */
export function SubscriptionPaywallSheet({
  open,
  onOpenChange,
  headline,
  description,
  ineligible,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  headline?: string;
  description?: string;
  ineligible?: boolean;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="max-h-[90vh] overflow-y-auto rounded-t-3xl border-border/60 bg-background text-foreground"
      >
        <SheetHeader className="text-left">
          <SheetTitle className="flex items-center gap-2">
            <Crown className="h-4 w-4 text-primary" />
            {headline ?? "Continue with NjikoTrade Pro"}
          </SheetTitle>
          <SheetDescription>
            {description ??
              "Your 3 free onboarding scans are complete. Subscribe for daily credit refills or top up your wallet."}
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 pb-4">
          <SubscriptionPaywallCard
            headline={headline ?? "Choose a plan to keep scanning"}
            description={
              description ??
              "Plans refresh your daily scan credits automatically and work across all scan types."
            }
            ineligible={ineligible}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
