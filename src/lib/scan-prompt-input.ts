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

export function localDayStart(now: Date, timezone: string): Date {
  const day = localDay(now, timezone);
  const resolvedTz = ZONE_OFFSETS[timezone.toUpperCase()] !== undefined
    ? timezone
    : (() => {
        try {
          new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
          return timezone;
        } catch {
          return "WAT";
        }
      })();

  const offset = ZONE_OFFSETS[resolvedTz.toUpperCase()];
  if (offset !== undefined) {
    return new Date(Date.parse(`${day}T00:00:00Z`) - offset * 60_000);
  }
  const midnightGuess = new Date(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: resolvedTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(midnightGuess);
  const part = (name: string) => Number(parts.find((p) => p.type === name)?.value);
  const offsetMs =
    Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second")) -
    midnightGuess.getTime();
  return new Date(Date.parse(`${day}T00:00:00Z`) - offsetMs);
}

export type DailyRealizedLossSummary = {
  amount: number | null;
  status: "verified_logged_closes" | "missing_realized_pnl" | "unverified_no_logged_closes";
  closedTradesToday: number;
  missingPnlCount: number;
  closedLossesToday: number;
};

/**
 * Summarizes today's logged realized losses in `timezone` without collapsing
 * missing realized P&L (`result_currency == null`) or zero logged closes into `$0`.
 */
export function summarizeDailyRealizedLoss(
  trades: { closed_at: string | null; status: string; result_currency: number | null }[],
  timezone: string,
  now: Date,
): DailyRealizedLossSummary {
  const today = localDay(now, timezone);
  let closedTradesToday = 0;
  let missingPnlCount = 0;
  let closedLossesToday = 0;
  let lossSum = 0;

  for (const trade of trades) {
    if (!trade?.closed_at) continue;
    const closed = new Date(trade.closed_at);
    if (!Number.isFinite(closed.getTime()) || closed > now || localDay(closed, timezone) !== today) {
      continue;
    }
    closedTradesToday += 1;
    const statusLower = String(trade.status ?? "").toLowerCase();
    const hasCurrency = trade.result_currency != null && Number.isFinite(Number(trade.result_currency));
    const amt = hasCurrency ? Number(trade.result_currency) : null;
    if (statusLower === "loss" || (amt != null && amt < 0)) {
      closedLossesToday += 1;
    }
    if (amt == null) {
      missingPnlCount += 1;
    } else if (amt < 0 || statusLower === "loss") {
      lossSum += Math.abs(amt);
    }
  }

  if (closedTradesToday === 0) {
    return {
      amount: null,
      status: "unverified_no_logged_closes",
      closedTradesToday: 0,
      missingPnlCount: 0,
      closedLossesToday: 0,
    };
  }
  if (missingPnlCount > 0) {
    return {
      amount: null,
      status: "missing_realized_pnl",
      closedTradesToday,
      missingPnlCount,
      closedLossesToday,
    };
  }
  return {
    amount: Math.round(lossSum * 100) / 100,
    status: "verified_logged_closes",
    closedTradesToday,
    missingPnlCount: 0,
    closedLossesToday,
  };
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