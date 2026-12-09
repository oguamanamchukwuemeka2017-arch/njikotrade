import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, ChevronDown, ExternalLink, Gift, Loader2, Lock, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { computeDeviceFingerprint } from "@/lib/device";
import { claimSocialTask, startYoutubeVerification } from "@/lib/social-tasks.functions";
import {
  SOCIAL_TASKS,
  SOCIAL_TASK_TOTAL,
  SELF_REPORT_PLATFORMS,
  useMySocialClaims,
  useSocialLinks,
  type SocialPlatform,
} from "@/lib/social-tasks";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const REASONS: Record<string, string> = {
  already_claimed: "You already claimed this task.",
  device_already_claimed: "This reward was already claimed on this device.",
};

/**
 * One-time "Follow & Earn" tasks. Stays visible until all four are done, then
 * disappears for good. Claims are gated per account AND per device server-side.
 */
export function FollowEarnCard({ className }: { className?: string }) {
  const session = useSession();
  const qc = useQueryClient();
  const linksQ = useSocialLinks();
  const claimsQ = useMySocialClaims();
  const [busy, setBusy] = useState<SocialPlatform | null>(null);
  const [open, setOpen] = useState(false);

  const claimFn = useServerFn(claimSocialTask);
  const startYt = useServerFn(startYoutubeVerification);

  const rows = claimsQ.data ?? [];
  const done = new Set(rows.map((c) => c.platform as string));
  const bundleClaimed = done.has("bundle");
  const selfDone = SELF_REPORT_PLATFORMS.every((p) => done.has(p));
  const links = new Map((linksQ.data ?? []).map((l) => [l.platform as SocialPlatform, l]));
  const completed = SOCIAL_TASKS.filter((t) => done.has(t.platform)).length;

  const mut = useMutation({
    mutationFn: async (platform: SocialPlatform) => {
      const fp = await computeDeviceFingerprint();
      if (!fp) throw new Error("Could not verify this device.");
      if (platform === "youtube") {
        const { url } = await startYt({
          data: { fingerprint: fp.fingerprint, legacyFingerprint: fp.legacy },
        });
        window.location.href = url;
        return null;
      }
      return claimFn({
        data: { platform, fingerprint: fp.fingerprint, legacyFingerprint: fp.legacy },
      });
    },
    onSuccess: (res) => {
      if (!res) return;
      if (res.granted) {
        toast.success(`+${res.amount} CR added 🎉`);
        qc.invalidateQueries({ queryKey: ["profile", "me"] });
        qc.invalidateQueries({ queryKey: ["social_task_claims"] });
        qc.invalidateQueries({ queryKey: ["credit_transactions"] });
      } else if (res.reason === "steps_pending") {
        toast.success("Step complete — finish all 4 to unlock 11 CR");
        qc.invalidateQueries({ queryKey: ["social_task_claims"] });
      } else {
        toast.message(REASONS[res.reason ?? ""] ?? "Reward unavailable");
        qc.invalidateQueries({ queryKey: ["social_task_claims"] });
      }
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Claim failed"),
    onSettled: () => setBusy(null),
  });

  if (!session) return null;
  if (claimsQ.isLoading || linksQ.isLoading) return null;
  if (bundleClaimed) return null;

  return (
    <div className={cn("rounded-2xl border border-primary/40 bg-card p-4", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <div className="flex items-center gap-2 text-sm font-bold">
          <Gift className="h-4 w-4 text-primary" /> Follow & Earn
        </div>
        <span className="flex items-center gap-1.5">
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-bold text-primary">
            {completed} / {SOCIAL_TASKS.length} steps
          </span>
          <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} />
        </span>
      </button>
      {open && (
      <>
      <p className="mt-1 text-[11px] text-muted-foreground">
        Complete all {SOCIAL_TASKS.length} to unlock {SOCIAL_TASK_TOTAL} CR — partial completion earns nothing.
        One-time only, once per device.
      </p>

      <div className="mt-3 divide-y divide-border/60 rounded-xl border border-border/60">
        {SOCIAL_TASKS.map((task) => {
          const stepDone = done.has(task.platform);
          const url = links.get(task.platform)?.url ?? "";
          const pending = busy === task.platform && mut.isPending;
          const locked = task.platform === "youtube" && !selfDone;
          return (
            <div key={task.platform} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-sm font-semibold">
                  {task.label}
                  {task.verified && <ShieldCheck className="h-3.5 w-3.5 text-primary" />}
                </div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {task.verified
                    ? locked
                      ? "final step — complete the other three first"
                      : `final step · verified subscription check unlocks ${SOCIAL_TASK_TOTAL} CR`
                    : "tap after following · no credit yet"}
                </div>
              </div>
              {stepDone ? (
                <span className="flex shrink-0 items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-bold text-success">
                  <Check className="h-3 w-3" /> Done
                </span>
              ) : locked ? (
                <span className="flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground">
                  <Lock className="h-3 w-3" /> Locked
                </span>
              ) : (
                <div className="flex shrink-0 items-center gap-1.5">
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="rounded-full border border-border/60 p-1.5 text-muted-foreground hover:text-foreground"
                      aria-label={`Open ${task.label}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : null}
                  <Button
                    size="sm"
                    variant="hero"
                    disabled={mut.isPending || (!url && task.platform !== "youtube")}
                    onClick={() => {
                      setBusy(task.platform);
                      mut.mutate(task.platform);
                    }}
                  >
                    {pending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : task.verified ? (
                      `Verify & claim ${SOCIAL_TASK_TOTAL} CR`
                    ) : (
                      "I've followed"
                    )}
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      </>
      )}
    </div>
  );
}
