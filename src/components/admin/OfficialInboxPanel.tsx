import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MessageSquare, Send, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { OfficialVerifiedBadge } from "@/components/OfficialVerifiedBadge";
import { AdminQueryErrorBanner, AdminStatusBadge } from "@/components/admin/AdminUiShared";
import {
  dispatchOfficialAnnouncementAdmin,
  getOfficialInboxOverview,
  getOfficialThreadMessagesAdmin,
  replyOfficialInboxThread,
} from "@/lib/admin-retention.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";

const CONFIRM_PHRASE = "CONFIRM OFFICIAL BROADCAST";

export function OfficialInboxPanel() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [dispatchCampaignId, setDispatchCampaignId] = useState<string | null>(null);
  const [testRecipientIdsText, setTestRecipientIdsText] = useState("");
  const [confirmationPhrase, setConfirmationPhrase] = useState("");

  const overviewQ = useQuery({
    queryKey: ["admin", "official-inbox", token],
    queryFn: async () => {
      try {
        return await getOfficialInboxOverview({ data: { stepUpToken: token ?? undefined, limit: 40 } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const threadQ = useQuery({
    queryKey: ["admin", "official-thread", selectedThreadId, token],
    enabled: Boolean(selectedThreadId),
    queryFn: async () => {
      try {
        return await getOfficialThreadMessagesAdmin({
          data: { stepUpToken: token ?? undefined, threadId: selectedThreadId! },
        });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const dispatchM = useMutation({
    mutationFn: async (input: { campaignId: string; recipientIds: string[]; confirmationPhrase: string }) => {
      return dispatchOfficialAnnouncementAdmin({
        data: {
          stepUpToken: token ?? undefined,
          campaignId: input.campaignId,
          mode: "test",
          recipientIds: input.recipientIds,
          confirmationPhrase: input.confirmationPhrase,
        },
      });
    },
    onSuccess: (res) => {
      toast.success(
        `Official test dispatch complete: ${res.sent} sent, ${res.skipped} skipped, ${res.duplicates} deduped`,
      );
      setDispatchCampaignId(null);
      setConfirmationPhrase("");
      qc.invalidateQueries({ queryKey: ["admin", "official-inbox"] });
      qc.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to dispatch official test message");
    },
  });

  const replyM = useMutation({
    mutationFn: async () => {
      return replyOfficialInboxThread({
        data: {
          stepUpToken: token ?? undefined,
          threadId: selectedThreadId!,
          body: replyDraft.trim(),
          clientMsgId: crypto.randomUUID(),
        },
      });
    },
    onSuccess: () => {
      setReplyDraft("");
      toast.success("Reply sent from NjikoTrade Official");
      qc.invalidateQueries({ queryKey: ["admin", "official-thread", selectedThreadId] });
      qc.invalidateQueries({ queryKey: ["admin", "official-inbox"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to send official reply");
    },
  });

  const data = overviewQ.data;
  const activeThread = data?.threads.find((t) => t.threadId === selectedThreadId) ?? null;

  return (
    <div className="space-y-4">
      {overviewQ.error && (
        <AdminQueryErrorBanner
          message={overviewQ.error instanceof Error ? overviewQ.error.message : "Failed to load official inbox"}
          onRetry={() => overviewQ.refetch()}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5">
        <div className="flex items-center gap-3">
          <img
            src={data?.officialAccount.avatarUrl || "/icon-192.png"}
            alt=""
            className="h-10 w-10 rounded-xl border border-amber-400/40 object-cover"
          />
          <div>
            <div className="flex items-center gap-1.5 text-sm font-bold">
              <span>{data?.officialAccount.displayName ?? "NjikoTrade Official"}</span>
              <OfficialVerifiedBadge showLabel />
            </div>
            <div className="text-[11px] text-muted-foreground">
              @{data?.officialAccount.handle ?? "njikotrade_official"} · Live all-customer broadcasts{" "}
              <span className="font-mono font-semibold text-amber-300">
                {data?.liveBroadcastsEnabled ? "ENABLED" : "LOCKED (Test/Admin Recipients Only)"}
              </span>
            </div>
          </div>
        </div>
        <AdminStatusBadge
          status={data?.liveBroadcastsEnabled ? "success" : "warning"}
          label={data?.liveBroadcastsEnabled ? "Live Broadcasts Unlocked" : "Live Broadcasts Locked"}
        />
      </div>

      {/* Aggregate Official Broadcast Delivery, Read & Reply Stats */}
      <div className="space-y-2 rounded-2xl border border-border/60 bg-card p-4">
        <div className="text-xs font-bold">Official Announcements — Aggregate Delivery, Read &amp; Reply Stats</div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border/60 text-[11px] text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">Announcement</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Segment</th>
                <th className="py-2 pr-3">Sent</th>
                <th className="py-2 pr-3">Skipped</th>
                <th className="py-2 pr-3">Read</th>
                <th className="py-2 pr-3">Replies</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40">
              {(data?.campaignStats ?? []).map((c) => (
                <tr key={c.campaignId}>
                  <td className="py-2 pr-3 font-semibold">{c.name}</td>
                  <td className="py-2 pr-3">
                    <AdminStatusBadge
                      status={c.isTransactional ? "info" : "neutral"}
                      label={c.isTransactional ? "Service Notice" : "Promotional"}
                    />
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px]">{c.segmentKey}</td>
                  <td className="py-2 pr-3 tabular-nums">{c.sentCount}</td>
                  <td className="py-2 pr-3 tabular-nums text-muted-foreground">{c.skippedCount}</td>
                  <td className="py-2 pr-3 tabular-nums text-primary">{c.readCount}</td>
                  <td className="py-2 pr-3 tabular-nums text-amber-300">{c.replyCount}</td>
                  <td className="py-2 text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={c.status === "cancelled"}
                      onClick={() => {
                        setDispatchCampaignId(c.campaignId);
                        setConfirmationPhrase("");
                      }}
                      className="h-7 text-[11px]"
                    >
                      Send Test (PIN + Confirm)
                    </Button>
                  </td>
                </tr>
              ))}
              {(data?.campaignStats.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={8} className="py-4 text-center text-muted-foreground">
                    Save an official announcement using Channel: &quot;Official Messages Inbox&quot; in Templates &amp; Draft Builder first.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {dispatchCampaignId && (
          <div className="mt-3 space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-amber-300">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              Explicit Confirmation — Test / Admin / Synthetic Recipients Only
            </div>
            <p className="text-[11px] text-muted-foreground">
              Enter comma-separated authorized admin or synthetic test UUIDs (max 10). Live customer broadcasts remain locked until final release approval.
            </p>
            <Input
              value={testRecipientIdsText}
              onChange={(e) => setTestRecipientIdsText(e.target.value)}
              placeholder="Recipient UUIDs (comma-separated)"
              className="h-8 font-mono text-xs"
            />
            <Input
              value={confirmationPhrase}
              onChange={(e) => setConfirmationPhrase(e.target.value)}
              placeholder={`Type ${CONFIRM_PHRASE}`}
              className="h-8 font-mono text-xs"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={dispatchM.isPending}
                onClick={() => {
                  const ids = testRecipientIdsText
                    .split(",")
                    .map((x) => x.trim())
                    .filter(Boolean);
                  dispatchM.mutate({
                    campaignId: dispatchCampaignId,
                    recipientIds: ids,
                    confirmationPhrase,
                  });
                }}
                className="h-8 text-xs"
              >
                {dispatchM.isPending ? "Sending…" : "Confirm & Send Test"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setDispatchCampaignId(null)}
                className="h-8 text-xs"
              >
                Close
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Admin Official Inbox — Customer Feedback & Replies */}
      <div className="grid gap-4 rounded-2xl border border-border/60 bg-card p-4 lg:grid-cols-5">
        <div className="space-y-2 lg:col-span-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold">Official Inbox Threads ({data?.threads.length ?? 0})</span>
            {overviewQ.isLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          </div>
          <div className="max-h-[340px] space-y-1.5 overflow-y-auto pr-1">
            {(data?.threads ?? []).map((t) => (
              <button
                key={t.threadId}
                type="button"
                onClick={() => setSelectedThreadId(t.threadId)}
                className={`w-full rounded-xl border p-2.5 text-left transition ${
                  selectedThreadId === t.threadId
                    ? "border-primary bg-primary/10"
                    : "border-border/60 bg-background/40 hover:border-primary/40"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-bold">
                    {t.customerHandle ? `@${t.customerHandle}` : t.customerId.slice(0, 8)}
                  </span>
                  {t.isUnreadByOfficial && (
                    <AdminStatusBadge status="warning" label="New Reply" />
                  )}
                </div>
                <p className="mt-1 truncate text-[11px] text-muted-foreground">
                  {t.latestPreview || "No messages yet"}
                </p>
              </button>
            ))}
            {(data?.threads.length ?? 0) === 0 && !overviewQ.isLoading && (
              <div className="py-6 text-center text-xs text-muted-foreground">
                No official inbox conversations yet.
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col space-y-3 rounded-xl border border-border/60 bg-background/40 p-3 lg:col-span-3">
          {!selectedThreadId ? (
            <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-muted-foreground">
              <MessageSquare className="mb-2 h-5 w-5" />
              Select an official thread to view customer feedback and reply as NjikoTrade Official.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-border/50 pb-2 text-xs">
                <span className="font-bold">
                  Thread with{" "}
                  {activeThread?.customerHandle
                    ? `@${activeThread.customerHandle}`
                    : activeThread?.customerId}
                </span>
                <AdminStatusBadge status={activeThread?.status ?? "accepted"} />
              </div>

              <div className="max-h-[240px] space-y-2 overflow-y-auto pr-1 text-xs">
                {threadQ.isLoading && (
                  <div className="flex h-20 items-center justify-center">
                    <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                  </div>
                )}
                {(threadQ.data?.messages ?? []).map((m) => {
                  const fromOfficial = m.sender_id === (data?.officialAccount.id ?? "00000000-0000-4000-8000-000000000001");
                  return (
                    <div
                      key={m.id}
                      className={`rounded-xl px-3 py-2 ${
                        fromOfficial
                          ? "ml-6 border border-amber-400/35 bg-amber-500/10"
                          : "mr-6 border border-border/60 bg-card"
                      }`}
                    >
                      <div className="mb-0.5 flex items-center justify-between text-[10px] text-muted-foreground">
                        <span className="font-semibold">
                          {fromOfficial
                            ? "NjikoTrade Official"
                            : `@${activeThread?.customerHandle || "customer"}`}
                          {m.announcement_category ? ` · ${m.announcement_category}` : ""}
                        </span>
                        <span>{new Date(m.created_at).toLocaleString()}</span>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-xs">{m.body}</p>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-end gap-2 border-t border-border/50 pt-2">
                <Textarea
                  rows={2}
                  value={replyDraft}
                  onChange={(e) => setReplyDraft(e.target.value)}
                  placeholder="Write an official reply to this customer..."
                  className="text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={!replyDraft.trim() || replyM.isPending}
                  onClick={() => replyM.mutate()}
                  className="h-9 gap-1 px-3 text-xs"
                >
                  <Send className="h-3.5 w-3.5" />
                  Reply
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
