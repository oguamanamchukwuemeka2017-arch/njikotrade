import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveCommunityLinks, type CommunityLinksPayload } from "@/lib/admin-security.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { EMPTY_LINKS, normalizeSupportLink, useCommunityLinks, type CommunityLinks } from "@/lib/community";

const FIELDS: { key: keyof CommunityLinks; label: string; placeholder: string }[] = [
  { key: "whatsapp_url", label: "WhatsApp channel", placeholder: "https://whatsapp.com/channel/…" },
  { key: "telegram_url", label: "Telegram group / channel", placeholder: "https://t.me/…" },
  { key: "youtube_url", label: "YouTube channel", placeholder: "https://youtube.com/@…" },
  { key: "instagram_url", label: "Instagram", placeholder: "https://instagram.com/…" },
  { key: "tiktok_url", label: "TikTok", placeholder: "https://tiktok.com/@…" },
  { key: "x_url", label: "X (Twitter)", placeholder: "https://x.com/…" },
  { key: "support_whatsapp_url", label: "WhatsApp Support (link or number)", placeholder: "+2348012345678 or https://wa.me/…" },
  { key: "support_telegram_url", label: "Telegram Support (@handle or link)", placeholder: "@njikosupport or https://t.me/…" },
];

/** Admin editor for the public community & social links. */
export function CommunityLinksCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const { data } = useCommunityLinks();
  const [form, setForm] = useState<CommunityLinks>(EMPTY_LINKS);

  useEffect(() => {
    if (data) setForm(data);
  }, [data]);

  const save = useMutation({
    mutationFn: async () => {
      const payload = Object.fromEntries(
        FIELDS.map(({ key }) => {
          let raw = (form[key] ?? "").trim();
          if (key === "support_whatsapp_url") raw = normalizeSupportLink("whatsapp", raw);
          if (key === "support_telegram_url") raw = normalizeSupportLink("telegram", raw);
          if (raw && !/^https?:\/\//i.test(raw)) throw new Error(`${key} must start with http:// or https://`);
          return [key, raw || null];
        }),
      ) as CommunityLinksPayload;
      await saveCommunityLinks({
        data: {
          stepUpToken: token ?? undefined,
          payload,
        },
      });
    },
    onSuccess: () => {
      toast.success("Community links saved");
      qc.invalidateQueries({ queryKey: ["community-links"] });
    },
    onError: (e: unknown) => {
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Could not save links");
    },
  });

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="text-sm font-bold">Community &amp; social links</div>
      <div className="text-[11px] text-muted-foreground">
        These URLs power the WhatsApp card on scan results and the Community section in Settings. Leave a
        field blank to hide that icon.
      </div>
      <div className="mt-3 space-y-3">
        {FIELDS.map((f) => (
          <label key={f.key} className="block text-[11px] text-muted-foreground">
            {f.label}
            <Input
              type="text"
              placeholder={f.placeholder}
              value={form[f.key] ?? ""}
              onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <Button size="sm" variant="hero" className="mt-4 w-full" disabled={save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save links
      </Button>
    </div>
  );
}
