import { useState } from "react";
import { Loader2, Ban, Flag } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { DmReportCategory } from "@/lib/dm";

const REPORT_LABELS: ReadonlyArray<{ value: DmReportCategory; label: string }> = [
  { value: "spam", label: "Spam or unwanted promotion" },
  { value: "scam_fraud", label: "Scam, phishing, or payment solicitation" },
  { value: "harassment", label: "Harassment or abusive behavior" },
  { value: "impersonation", label: "Impersonation" },
  { value: "other", label: "Other safety concern" },
];

export function DmBlockConfirmDialog({
  open,
  onOpenChange,
  peerHandle,
  isPending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  peerHandle: string;
  isPending?: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Ban className="h-4 w-4 text-destructive" />
            Block @{peerHandle}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            They will no longer be able to send you messages or start new message requests. You can unblock them later from this conversation.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            onClick={(e) => {
              e.preventDefault();
              onConfirm();
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            Block user
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DmReportAbuseDialog({
  open,
  onOpenChange,
  peerHandle,
  isPending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  peerHandle: string;
  isPending?: boolean;
  onSubmit: (payload: { category: DmReportCategory; details?: string }) => void;
}) {
  const [category, setCategory] = useState<DmReportCategory>("scam_fraud");
  const [details, setDetails] = useState("");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!isPending) onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Flag className="h-4 w-4 text-amber-400" />
            Report @{peerHandle}
          </DialogTitle>
          <DialogDescription>
            Reports are logged securely for authorized moderator review alongside recent conversation context.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <div className="space-y-1.5" role="radiogroup" aria-label="Report reason">
            {REPORT_LABELS.map((item) => (
              <label
                key={item.value}
                className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-border/60 bg-card px-3 py-2 text-xs hover:bg-accent/40"
              >
                <input
                  type="radio"
                  name="dm-report-category"
                  value={item.value}
                  checked={category === item.value}
                  onChange={() => setCategory(item.value)}
                  className="accent-primary"
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>

          <div>
            <Textarea
              value={details}
              onChange={(e) => setDetails(e.target.value.slice(0, 1000))}
              placeholder="Optional context (what happened?)"
              rows={3}
              maxLength={1000}
              className="resize-none text-xs"
            />
            <div className="mt-1 text-right text-[10px] text-muted-foreground">
              {details.length}/1000
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={isPending}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isPending}
            onClick={() => {
              onSubmit({ category, details: details.trim() || undefined });
              setDetails("");
            }}
          >
            {isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            Submit report
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
