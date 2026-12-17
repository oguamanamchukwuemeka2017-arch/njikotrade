import { ShieldAlert, ShieldCheck, Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  DM_PRIVACY_MODE_OPTIONS,
  DM_SCAM_WARNING,
  DM_SECURITY_DISCLOSURE,
  type DmPrivacyMode,
} from "@/lib/dm";
import { cn } from "@/lib/utils";

export function DmPrivacySettingsCard({
  allowMessagesFrom,
  readReceiptsEnabled,
  messageNotificationsEnabled = true,
  isLoading,
  isSaving,
  errorReason,
  onChangeMode,
  onToggleReadReceipts,
  onToggleMessageNotifications,
}: {
  allowMessagesFrom: DmPrivacyMode;
  readReceiptsEnabled: boolean;
  messageNotificationsEnabled?: boolean;
  isLoading?: boolean;
  isSaving?: boolean;
  errorReason?: string | null;
  onChangeMode: (mode: DmPrivacyMode) => void;
  onToggleReadReceipts: (next: boolean) => void;
  onToggleMessageNotifications?: (next: boolean) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
        <div className="mb-1 flex items-center gap-1.5 font-bold text-amber-100">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          Scam & Account Safety Notice
        </div>
        <p>{DM_SCAM_WARNING}</p>
      </div>

      {errorReason && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {errorReason}
        </div>
      )}

      <div>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Who can message you
          </h3>
          {(isLoading || isSaving) && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </div>
        <div className="space-y-2" role="radiogroup" aria-label="Who can message you">
          {DM_PRIVACY_MODE_OPTIONS.map((opt) => {
            const active = allowMessagesFrom === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={isLoading || isSaving}
                onClick={() => {
                  if (!active) onChangeMode(opt.value);
                }}
                className={cn(
                  "flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-left transition",
                  active
                    ? "border-primary/60 bg-primary/10"
                    : "border-border/60 bg-card hover:bg-accent/40",
                )}
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-foreground">{opt.label}</div>
                  <div className="text-xs text-muted-foreground">{opt.description}</div>
                </div>
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1 h-4 w-4 shrink-0 rounded-full border-2",
                    active ? "border-primary bg-primary" : "border-muted-foreground/40",
                  )}
                />
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card p-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-foreground">Read receipts</div>
          <p className="text-xs text-muted-foreground">
            Show read status only when both you and the other trader have read receipts enabled.
          </p>
        </div>
        <Switch
          aria-label="Toggle read receipts"
          checked={readReceiptsEnabled}
          disabled={isLoading || isSaving}
          onCheckedChange={onToggleReadReceipts}
        />
      </div>

      {onToggleMessageNotifications && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card p-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground">
              Private message push alerts
            </div>
            <p className="text-xs text-muted-foreground">
              Receive grouped push notifications when new messages arrive. Alerts never show message text or private trade details on your lock screen.
            </p>
          </div>
          <Switch
            aria-label="Toggle private message push notifications"
            checked={messageNotificationsEnabled}
            disabled={isLoading || isSaving}
            onCheckedChange={onToggleMessageNotifications}
          />
        </div>
      )}

      <div className="rounded-xl border border-border/60 bg-muted/30 p-3 text-[11px] leading-relaxed text-muted-foreground">
        <div className="mb-1 flex items-center gap-1.5 font-semibold text-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-primary" />
          Privacy & Storage Disclosure
        </div>
        <p>{DM_SECURITY_DISCLOSURE}</p>
      </div>
    </div>
  );
}
