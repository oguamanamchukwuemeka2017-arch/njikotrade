/** Prompt-only context helpers; never used for scoring, throttling or credits. */
const ZONE_OFFSETS: Record<string, number> = {
  WAT: 60, GMT: 0, BST: 60, CET: 60, EET: 120,
  EST: -300, CST: -360, PST: -480, JST: 540, AEST: 600, IST: 330,
};

/** ISO local server timestamp, including the user's UTC offset at scan time. */
export function scanTimeLocal(date: Date, timezone: string): string {
  let offset = ZONE_OFFSETS[timezone.toUpperCase()];
  if (offset === undefined) {
    try {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      }).formatToParts(date);
      const part = (name: string) => Number(parts.find(p => p.type === name)?.value);
      offset = Math.round((Date.UTC(part("year"), part("month") - 1, part("day"),
        part("hour"), part("minute"), part("second")) - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
    } catch {
      offset = ZONE_OFFSETS.WAT;
    }
  }
  const absolute = Math.abs(offset);
  const suffix = `${offset >= 0 ? "+" : "-"}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
  return new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19) + suffix;
}

function localDay(date: Date, timezone: string): string {
  const offset = ZONE_OFFSETS[timezone.toUpperCase()];
  if (offset !== undefined) {
    return new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 10);
  }
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    }).format(date);
  } catch {
    return localDay(date, "WAT");
  }
}

export function dailyLoggedLoss(
  trades: { closed_at: string | null; status: string; result_currency: number | null }[],
  timezone: string,
  now: Date,
): number {
  const today = localDay(now, timezone);
  return trades.reduce((sum, trade) => {
    if (!trade.closed_at || trade.result_currency == null || !Number.isFinite(trade.result_currency)) return sum;
    const closed = new Date(trade.closed_at);
    if (!Number.isFinite(closed.getTime()) || closed > now || localDay(closed, timezone) !== today) return sum;
    if (trade.result_currency < 0 || trade.status.toLowerCase() === "loss") {
      return sum + Math.abs(trade.result_currency);
    }
    return sum;
  }, 0);
}