import { MIN_RR, minRrForAccount } from "@/lib/stop-rr";
import { isActionableBias } from "@/lib/scan-shared";

export function latestEntryLine(input: {
  bias?: string | null;
  pending?: boolean;
  scannedAt?: string | null;
  entry?: number | null;
  stop?: number | null;
  tp2?: number | null;
  isPropFirm?: boolean;
  strictV39?: boolean;
}): string | null {
  const { entry, stop, tp2, scannedAt } = input;
  if (input.pending || !isActionableBias(input.bias) || !scannedAt ||
      entry == null || stop == null || tp2 == null ||
      ![entry, stop, tp2].every(Number.isFinite)) return null;
  const time = new Date(scannedAt);
  if (!Number.isFinite(time.getTime())) return null;
  const minRr = input.strictV39 || input.isPropFirm ? minRrForAccount({ isPropFirm: input.isPropFirm, strictV39: true }) : MIN_RR;
  const limit = (tp2 + minRr * stop) / (1 + minRr);
  const precision = Math.min(8, Math.max(...[entry, stop, tp2].map(n => (String(n).split(".")[1] ?? "").length)));
  const price = Number(limit.toFixed(precision));
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(time);
  return `Scanned ${clock} WAT - skip if price is already beyond ${price}; past that the reward is below ${minRr}x the risk.`;
}