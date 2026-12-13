/**
 * Renders a clean, shareable NjikoTrade signal card (PNG) from trade data.
 * Everything on it is derived from the trade itself — no chart screenshot.
 */
import type { FeedTrade } from "@/lib/feed";
import { suggestedLot } from "@/lib/lot-size";
import { resolveDisplayScore } from "@/lib/result-display";
import { binaryExpiryLabel } from "@/lib/scan-shared";

const BG = "#0B0F14";
const CARD = "#11171F";
const ACCENT = "#00E5A0";
const BUY = "#22D37E";
const SELL = "#FF5C5C";
const MUTED = "rgba(255,255,255,0.55)";

const W = 1080;
const H = 1700;

const RISK_ACCOUNTS = [500, 1000, 3000, 5000, 10000];

function fmt(n: number | null | undefined) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const dp = abs >= 1000 ? 2 : abs >= 100 ? 3 : 5;
  return n.toFixed(dp).replace(/0+$/, "").replace(/\.$/, "");
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const font = (weight: number, size: number) =>
  `${weight} ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;

export async function renderSignalCard(
  trade: FeedTrade,
  opts: { handle?: string; lot?: number | null } = {},
): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const dir = (trade.direction || "").trim().toUpperCase();
  const isBinary = String((trade as any).trade_type || "").toLowerCase() === "binary";
  let dirLabel =
    dir.startsWith("B") || dir.startsWith("L")
      ? "BUY"
      : dir.startsWith("S")
        ? "SELL"
        : "—";
  if (dirLabel === "—" && typeof trade.entry === "number") {
    if (typeof trade.tp === "number") dirLabel = trade.tp > trade.entry ? "BUY" : "SELL";
    else if (typeof trade.sl === "number") dirLabel = trade.sl < trade.entry ? "BUY" : "SELL";
  }
  // Binary platforms have no buy/sell orders — the call is UP or DOWN.
  if (isBinary) dirLabel = dirLabel === "BUY" ? "UP" : dirLabel === "SELL" ? "DOWN" : "—";
  const dirColor =
    dirLabel === "BUY" || dirLabel === "UP" ? BUY : dirLabel === "SELL" || dirLabel === "DOWN" ? SELL : MUTED;

  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  // Header
  ctx.textBaseline = "middle";
  ctx.fillStyle = ACCENT;
  ctx.font = font(900, 64);
  ctx.fillText("NjikoTrade", 72, 108);
  ctx.fillStyle = MUTED;
  ctx.font = font(600, 28);
  ctx.fillText("AI-graded trade setups", 72, 164);
  ctx.fillStyle = ACCENT;
  ctx.fillRect(72, 208, W - 144, 4);

  // Pair + timeframe
  ctx.fillStyle = "#FFFFFF";
  ctx.font = font(900, 84);
  ctx.fillText(trade.pair, 72, 300);
  ctx.fillStyle = MUTED;
  ctx.font = font(700, 34);
  ctx.fillText(`${trade.timeframe}  ·  ${trade.market.toUpperCase()}`, 72, 366);

  // Direction block
  roundRect(ctx, 72, 412, W - 144, 190, 32);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = dirColor;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.fillStyle = MUTED;
  ctx.font = font(700, 26);
  ctx.fillText("DIRECTION", 112, 468);
  ctx.fillStyle = dirColor;
  ctx.font = font(900, 108);
  ctx.fillText(dirLabel, 112, 548);

  // AI score dial (right of direction)
  ctx.textAlign = "right";
  ctx.fillStyle = MUTED;
  ctx.font = font(700, 26);
  ctx.fillText("AI CONFIDENCE", W - 112, 468);
  const displayScore = resolveDisplayScore(trade);
  ctx.fillStyle = ACCENT;
  ctx.font = font(900, 92);
  ctx.fillText(`${displayScore}/100`, W - 112, 548);
  ctx.textAlign = "left";

  if (isBinary) {
    // Binary card: expiry + confidence instead of entry / stop / target.
    const expiry = binaryExpiryLabel(trade.timeframe);
    const conf = `${displayScore}/100`;
    let by = 646;
    for (const [label, value, color] of [
      ["EXPIRY TIME", expiry, "#FFFFFF"],
      ["CONFIDENCE", conf, ACCENT],
    ] as Array<[string, string, string]>) {
      roundRect(ctx, 72, by, W - 144, 118, 24);
      ctx.fillStyle = CARD;
      ctx.fill();
      ctx.fillStyle = MUTED;
      ctx.font = font(700, 26);
      ctx.fillText(label, 112, by + 59);
      ctx.textAlign = "right";
      ctx.fillStyle = color;
      ctx.font = font(800, 52);
      ctx.fillText(value, W - 112, by + 59);
      ctx.textAlign = "left";
      by += 134;
    }

    roundRect(ctx, 72, by, W - 144, 190, 24);
    ctx.fillStyle = CARD;
    ctx.fill();
    ctx.strokeStyle = "rgba(255,92,92,0.45)";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = SELL;
    ctx.font = font(900, 34);
    ctx.fillText("RISK WARNING", 112, by + 56);
    ctx.fillStyle = MUTED;
    ctx.font = font(600, 26);
    ctx.fillText("Binary trading carries high risk — never", 112, by + 108);
    ctx.fillText("invest more than 2% per trade.", 112, by + 146);
    by += 190 + 46;

    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.font = font(600, 24);
    ctx.fillText(new Date(trade.created_at).toLocaleString(), 72, by + 4);
    if (opts.handle) {
      ctx.fillStyle = MUTED;
      ctx.font = font(700, 28);
      ctx.fillText(`Shared by ${opts.handle}`, 72, by + 48);
    }

    ctx.fillStyle = ACCENT;
    ctx.fillRect(72, H - 172, W - 144, 3);
    ctx.textAlign = "center";
    ctx.fillStyle = ACCENT;
    ctx.font = font(900, 40);
    ctx.fillText("njikotrade.com", W / 2, H - 96);
    ctx.textAlign = "left";
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  }

  // Levels
  const rows: Array<[string, string, string]> = [
    ["ENTRY", fmt(trade.entry), "#FFFFFF"],
    ["STOP LOSS", fmt(trade.sl), SELL],
    ["TAKE PROFIT", fmt(trade.tp), BUY],
  ];
  let y = 646;
  for (const [label, value, color] of rows) {
    roundRect(ctx, 72, y, W - 144, 118, 24);
    ctx.fillStyle = CARD;
    ctx.fill();
    ctx.fillStyle = MUTED;
    ctx.font = font(700, 26);
    ctx.fillText(label, 112, y + 59);
    ctx.textAlign = "right";
    ctx.fillStyle = color;
    ctx.font = font(800, 52);
    ctx.fillText(value, W - 112, y + 59);
    ctx.textAlign = "left";
    y += 134;
  }

  // Risk guide — lot size per account size at 1% risk on this trade's SL distance
  const guideH = 132 + RISK_ACCOUNTS.length * 52 + 70;
  roundRect(ctx, 72, y, W - 144, guideH, 24);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.strokeStyle = "rgba(0,229,160,0.35)";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = ACCENT;
  ctx.font = font(900, 34);
  ctx.fillText("RISK GUIDE", 112, y + 52);
  ctx.fillStyle = MUTED;
  ctx.font = font(600, 24);
  ctx.fillText("Based on this trade's stop loss distance at 1% risk", 112, y + 96);

  let ry = y + 152;
  for (const acct of RISK_ACCOUNTS) {
    const lot = suggestedLot({
      pair: trade.pair,
      market: trade.market,
      entry: trade.entry,
      sl: trade.sl,
      accountSize: acct,
      riskPct: 1,
    });
    ctx.fillStyle = "#FFFFFF";
    ctx.font = font(700, 30);
    ctx.fillText(`$${acct.toLocaleString()} account`, 112, ry);
    ctx.textAlign = "right";
    ctx.fillStyle = ACCENT;
    ctx.font = font(800, 34);
    ctx.fillText(lot != null ? `${lot.toFixed(2)} lots` : "—", W - 112, ry);
    ctx.textAlign = "left";
    ry += 52;
  }
  ctx.fillStyle = MUTED;
  ctx.font = font(600, 22);
  ctx.fillText("Always risk only 1-2% per trade. These are calculated", 112, ry + 16);
  ctx.fillText("for this specific trade's stop loss distance.", 112, ry + 46);
  y += guideH + 46;

  // Footer
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.font = font(600, 24);
  ctx.fillText(new Date(trade.created_at).toLocaleString(), 72, y + 4);
  if (opts.handle) {
    ctx.fillStyle = MUTED;
    ctx.font = font(700, 28);
    ctx.fillText(`Shared by ${opts.handle}`, 72, y + 48);
  }

  ctx.fillStyle = ACCENT;
  ctx.fillRect(72, H - 172, W - 144, 3);
  ctx.textAlign = "center";
  ctx.fillStyle = ACCENT;
  ctx.font = font(900, 40);
  ctx.fillText("njikotrade.com", W / 2, H - 96);
  ctx.textAlign = "left";

  return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
}
