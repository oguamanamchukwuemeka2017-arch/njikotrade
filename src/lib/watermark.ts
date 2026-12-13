/**
 * Draws NjikoTrade branding onto a downloaded/shared chart image so the asset
 * promotes the platform wherever it lands on social.
 */
import type { FeedTrade } from "@/lib/feed";
import { resolveDisplayScore } from "@/lib/result-display";

const BRAND = "NjikoTrade";
const SITE = "njikotrade.com";
const ACCENT = "#00E5A0";

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = "anonymous";
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("decode_failed"));
    el.src = url;
  });
}

export function watermarkCaption(trade: FeedTrade, handle?: string) {
  const parts = [`${trade.pair} · ${trade.timeframe}`];
  if (trade.confidence_pct != null || trade.score != null) {
    parts.push(`AI grade ${resolveDisplayScore(trade)}/100`);
  }
  if (handle) parts.push(handle.startsWith("@") ? handle : `@${handle}`);
  return parts.join("  •  ");
}

/**
 * Returns a branded copy of the chart as a Blob. Falls back to the original
 * blob if the canvas pipeline is unavailable (SSR, tainted image, decode fail).
 */
export async function watermarkChart(
  blobOrUrl: Blob | string,
  trade: FeedTrade,
  handle?: string,
): Promise<Blob> {
  const objectUrl = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  const cleanup = () => {
    if (typeof blobOrUrl !== "string") URL.revokeObjectURL(objectUrl);
  };
  const fallback = async () =>
    typeof blobOrUrl === "string" ? await (await fetch(blobOrUrl)).blob() : blobOrUrl;

  if (typeof document === "undefined") return fallback();

  try {
    const img = await loadImage(objectUrl);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const bar = Math.max(64, Math.round(h * 0.11));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h + bar;
    const ctx = canvas.getContext("2d");
    if (!ctx) return fallback();

    ctx.fillStyle = "#0B0F14";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, w, h);

    // Accent rule between chart and brand bar
    ctx.fillStyle = ACCENT;
    ctx.fillRect(0, h, w, Math.max(2, Math.round(bar * 0.035)));

    const pad = Math.round(bar * 0.28);
    const brandSize = Math.round(bar * 0.36);
    const metaSize = Math.round(bar * 0.24);

    ctx.textBaseline = "middle";
    ctx.fillStyle = ACCENT;
    ctx.font = `800 ${brandSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.fillText(BRAND, pad, h + bar * 0.4);

    ctx.fillStyle = "rgba(255,255,255,0.72)";
    ctx.font = `600 ${metaSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.fillText(watermarkCaption(trade, handle), pad, h + bar * 0.75);

    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.font = `700 ${metaSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.fillText(SITE, w - pad, h + bar * 0.4);
    ctx.fillStyle = "rgba(255,255,255,0.38)";
    ctx.font = `500 ${Math.round(metaSize * 0.9)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.fillText("AI-graded setups", w - pad, h + bar * 0.75);

    // Corner watermark over the chart itself, so crops stay branded
    ctx.textAlign = "left";
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = ACCENT;
    ctx.font = `800 ${Math.round(bar * 0.3)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.fillText(BRAND, pad, pad + bar * 0.15);
    ctx.globalAlpha = 1;

    const out = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png"),
    );
    return out ?? (await fallback());
  } catch {
    return fallback();
  } finally {
    cleanup();
  }
}
