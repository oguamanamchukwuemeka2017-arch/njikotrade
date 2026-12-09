import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { registerRewardedAdHost, type RewardedAdRequest } from "@/lib/ad-modal";

const BANNER_SRC_DOC = `
  <!DOCTYPE html>
  <html>
    <head>
      <style>
        html { background: transparent; }
        body { margin: 0; padding: 0; display: flex; justify-content: center; align-items: center; background: transparent; overflow: hidden; }
      </style>
    </head>
    <body>
      <div id="container-facfecb8a9ddb46b1ff50a9490ebd004"></div>
      <script async="async" data-cfasync="false" src="https://pl31517370.profitableratecpmnetwork.com/facfecb8a9ddb46b1ff50a9490ebd004/invoke.js"></script>
    </body>
  </html>
`;

function AdsterraBanner() {
  return (
    <div className="relative h-[260px] w-full overflow-hidden bg-background">
      <span className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
        Loading Sponsor Creative...
      </span>
      <iframe
        title="Sponsored Ad"
        srcDoc={BANNER_SRC_DOC}
        className="relative h-[260px] w-full border-0 bg-transparent overflow-hidden"
      />
    </div>
  );
}

/**
 * Full-screen sponsored-video placement with a real countdown. Mounted once in
 * the root layout; any rewarded-ad call opens it and waits for completion.
 */
export function RewardedAdModal() {
  const [req, setReq] = useState<RewardedAdRequest | null>(null);
  const [left, setLeft] = useState(0);
  const resolverRef = useRef<((rewarded: boolean) => void) | null>(null);

  useEffect(() => {
    registerRewardedAdHost((request, resolve) => {
      resolverRef.current = resolve;
      setReq(request);
      setLeft(request.seconds);
    });
    return () => registerRewardedAdHost(null);
  }, []);

  useEffect(() => {
    if (!req) return;
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [req, left]);

  const finish = useCallback((rewarded: boolean) => {
    resolverRef.current?.(rewarded);
    resolverRef.current = null;
    setReq(null);
  }, []);

  if (!req) return null;

  const done = left <= 0;
  const progress = ((req.seconds - left) / req.seconds) * 100;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 p-4 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-2xl border border-border/60 bg-card p-4 shadow-2xl">
        <div className="flex items-center gap-2">
          <div className="text-sm font-bold">Sponsored Partner Offer</div>
          <span className="ml-auto rounded-full border border-border/60 px-2 py-0.5 text-[11px] font-bold tabular-nums">
            {done ? "Ready" : `${left}s`}
          </span>
          <button
            aria-label="Close ad"
            className="rounded-full p-1 text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => finish(done)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 w-full overflow-hidden rounded-xl border border-border/60 bg-card">
          <AdsterraBanner />
        </div>

        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary transition-all duration-1000 ease-linear"
            style={{ width: `${progress}%` }}
          />
        </div>

        {req.note && (
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{req.note}</p>
        )}

        <Button
          variant="hero"
          className="mt-3 w-full rounded-full text-[12px]"
          disabled={!done}
          onClick={() => finish(true)}
        >
          {done ? req.rewardLabel : `${req.rewardLabel} (${left}s)`}
        </Button>
        <button
          className="mt-2 w-full text-center text-[11px] text-muted-foreground hover:text-foreground"
          onClick={() => finish(false)}
        >
          Skip ad (no reward)
        </button>
      </div>
    </div>
  );
}
