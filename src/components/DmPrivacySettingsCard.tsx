import { ShieldAlert, ShieldCheck, Loader2, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  DM_PRIVACY_MODE_OPTIONS,
  DM_SCAM_WARNING,
  DM_SECURITY_DISCLOSURE,
  type DmPrivacyMode,
} from "@/lib/dm";
import type { DmBlockedUserView } from "@/lib/dm.server";
import { cn } from "@/lib/utils";

export function DmPrivacySettingsCard({
  allowMessagesFrom,
  readReceiptsEnabled,
  messageNotificationsEnabled = true,
  officialAnnouncementsMuted = false,
  blockedUsers,
  isBlockedLoading,
  unblockingUserId,
  isLoading,
  isSaving,
  errorReason,
  onChangeMode,
  onToggleReadReceipts,
  onToggleMessageNotifications,
  onToggleOfficialMuted,
  onUnblockUser,
}: {
  allowMessagesFrom: DmPrivacyMode;
  readReceiptsEnabled: boolean;
  messageNotificationsEnabled?: boolean;
  officialAnnouncementsMuted?: boolean;
  blockedUsers?: readonly DmBlockedUserView[];
  isBlockedLoading?: boolean;
  unblockingUserId?: string | null;
  isLoading?: boolean;
  isSaving?: boolean;
  errorReason?: string | null;
  onChangeMode: (mode: DmPrivacyMode) => void;
  onToggleReadReceipts: (next: boolean) => void;
  onToggleMessageNotifications?: (next: boolean) => void;
  onToggleOfficialMuted?: (next: boolean) => void;
  onUnblockUser?: (targetUserId: string) => void;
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

      {onToggleOfficialMuted && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card p-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground">
              Mute promotional NjikoTrade Official updates
            </div>
            <p className="text-xs text-muted-foreground">
              Pause promotional updates from @njikotrade_official while still keeping essential account or service notices.
            </p>
          </div>
          <Switch
            aria-label="Mute promotional official updates"
            checked={officialAnnouncementsMuted}
            disabled={isLoading || isSaving}
            onCheckedChange={onToggleOfficialMuted}
          />
        </div>
      )}

      {onUnblockUser && (
        <div className="space-y-2 rounded-xl border border-border/60 bg-card p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <UserX className="h-4 w-4 text-muted-foreground" />
              Blocked accounts
            </div>
            {isBlockedLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          </div>
          {!blockedUsers || blockedUsers.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No blocked accounts. Blocked traders cannot message you or send push alerts.
            </p>
          ) : (
            <div className="space-y-2">
              {blockedUsers.map((b) => {
                const label = b.profile?.handle
                  ? `@${b.profile.handle}`
                  : b.profile?.display_name || `${b.blocked_id.slice(0, 8)}…`;
                const isBusy = unblockingUserId === b.blocked_id;
                return (
                  <div
                    key={b.blocked_id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/50 px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-foreground">{label}</div>
                      <div className="truncate text-[10px] text-muted-foreground">
                        Blocked {new Date(b.created_at).toLocaleDateString()}
                        {b.reason ? ` · ${b.reason}` : ""}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      aria-label={`Unblock ${label}`}
                      onClick={() => onUnblockUser(b.blocked_id)}
                      className="h-7 shrink-0 px-2.5 text-[11px]"
                    >
                      {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Unblock"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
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
