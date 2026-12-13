import { useState } from "react";
import { toast } from "sonner";
import { Link2, Share2, Image as ImageIcon, Loader2, MessageCircle, Send, Twitter } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { FeedTrade } from "@/lib/feed";
import { resolveChartUrl } from "@/lib/chart-storage";
import { resolveDisplayScore } from "@/lib/result-display";
import { watermarkChart } from "@/lib/watermark";

export function shareUrlFor(tradeId: string) {
  return typeof window !== "undefined" ? `${window.location.origin}/?trade=${tradeId}` : "";
}

export function shareTextFor(trade: FeedTrade, handle: string) {
  return `${handle} · ${trade.pair} ${trade.timeframe} — AI-graded ${resolveDisplayScore(trade)}/100 on NjikoTrade`;
}

async function fetchChartFile(trade: FeedTrade, handle: string): Promise<File | null> {
  if (!trade.image_url) return null;
  try {
    const chartUrl = await resolveChartUrl(trade.image_url);
    if (!chartUrl) return null;
    const res = await fetch(chartUrl);
    const blob = await watermarkChart(await res.blob(), trade, handle);
    const ext = (blob.type.split("/")[1] || "png").replace("jpeg", "jpg");
    return new File([blob], `njikotrade-${trade.pair.replace(/\W+/g, "-")}-chart.${ext}`, {
      type: blob.type || "image/png",
    });
  } catch {
    return null;
  }
}

export function ShareSheet({
  trade,
  handle,
  open,
  onOpenChange,
}: {
  trade: FeedTrade;
  handle: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const url = shareUrlFor(trade.id);
  const text = shareTextFor(trade, handle);
  const encoded = encodeURIComponent(`${text}\n${url}`);

  const nativeShare = async (withImage: boolean) => {
    setBusy(withImage ? "image" : "native");
    try {
      const nav = typeof navigator !== "undefined" ? navigator : undefined;
      if (withImage) {
        const file = await fetchChartFile(trade, handle);
        if (file && nav?.canShare?.({ files: [file] })) {
          await nav.share({ title: "NjikoTrade setup", text, url, files: [file] });
          onOpenChange(false);
          return;
        }
        if (file) {
          const objUrl = URL.createObjectURL(file);
          const a = document.createElement("a");
          a.href = objUrl;
          a.download = file.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
          toast.success("Chart saved — attach it in your post");
          onOpenChange(false);
          return;
        }
        toast.error("No chart image on this setup");
        return;
      }
      if (nav?.share) {
        await nav.share({ title: "NjikoTrade setup", text, url });
        onOpenChange(false);
        return;
      }
      await navigator.clipboard.writeText(`${text}\n${url}`);
      toast.success("Link copied to clipboard");
      onOpenChange(false);
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") toast.error("Could not share this setup");
    } finally {
      setBusy(null);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
      onOpenChange(false);
    } catch {
      toast.error("Could not copy link");
    }
  };

  const openExternal = (href: string) => {
    window.open(href, "_blank", "noopener,noreferrer");
    onOpenChange(false);
  };

  const targets = [
    { key: "whatsapp", label: "WhatsApp", icon: MessageCircle, href: `https://wa.me/?text=${encoded}` },
    { key: "x", label: "X", icon: Twitter, href: `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}` },
    { key: "telegram", label: "Telegram", icon: Send, href: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}` },
  ];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="rounded-t-2xl border-border/60">
        <SheetHeader className="text-left">
          <SheetTitle className="text-base">Share this setup</SheetTitle>
        </SheetHeader>

        <div className="mt-4 space-y-2">
          <button
            type="button"
            onClick={() => void nativeShare(false)}
            className="flex w-full items-center gap-3 rounded-xl border border-primary/40 bg-primary/10 px-3 py-3 text-sm font-bold text-primary"
          >
            {busy === "native" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
            Share to apps…
          </button>

          {trade.image_url && (
            <button
              type="button"
              onClick={() => void nativeShare(true)}
              className="flex w-full items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-3 text-sm font-semibold"
            >
              {busy === "image" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageIcon className="h-4 w-4" />}
              Share chart image
            </button>
          )}

          <div className="grid grid-cols-3 gap-2">
            {targets.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => openExternal(t.href)}
                className="flex flex-col items-center gap-1.5 rounded-xl border border-border/60 bg-card px-2 py-3 text-[11px] font-semibold"
              >
                <t.icon className="h-4 w-4 text-primary" />
                {t.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void copyLink()}
            className="flex w-full items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-3 text-sm font-semibold"
          >
            <Link2 className="h-4 w-4" />
            Copy link
          </button>

          <p className="pt-1 text-[11px] text-muted-foreground">
            Shared links open the setup on NjikoTrade — locked levels stay locked.
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}