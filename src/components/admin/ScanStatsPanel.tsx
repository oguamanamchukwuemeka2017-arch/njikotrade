import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { getScanStats } from "@/lib/scan-audit.functions";
import { VERDICT_BUCKETS, type VerdictStatsRow } from "@/lib/scan-audit";

const MARKETS = ["", "Forex", "Gold", "Crypto", "Stocks", "Indices", "Auto-Detect"];
const TIMEFRAMES = ["", "M1", "M5", "M15", "M30", "H1", "H4", "D1"];

function StatsTable({ title, rows }: { title: string; rows: VerdictStatsRow[] }) {
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto">
      <div className="mb-1 text-[11px] font-bold uppercase tracking-widest text-muted-foreground">{title}</div>
      <table className="w-full text-left text-[11px] tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-2">{title}</th>
            {VERDICT_BUCKETS.map((b) => (
              <th key={b}>{b}</th>
            ))}
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-border/60">
              <td className="max-w-40 truncate py-2 pr-2" title={row.key}>{row.key}</td>
              {VERDICT_BUCKETS.map((b) => (
                <td key={b}>{row.counts[b] || 0}</td>
              ))}
              <td className="font-bold">{row.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Read-only verdict rollup: per day (14 days) and per prompt version. */
export function ScanStatsPanel() {
  const statsFn = useServerFn(getScanStats);
  const [market, setMarket] = useState("");
  const [timeframe, setTimeframe] = useState("");
  const stats = useQuery({
    queryKey: ["admin", "scan-stats", market, timeframe],
    queryFn: () => statsFn({ data: { market: market || undefined, timeframe: timeframe || undefined } }),
    refetchInterval: 60000,
  });

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-bold">Verdict stats · last 14 days</h3>
        <select
          value={market}
          onChange={(e) => setMarket(e.target.value)}
          className="ml-auto h-8 rounded-lg border border-border/60 bg-card px-2 text-[11px]"
          aria-label="Filter by market"
        >
          {MARKETS.map((m) => (
            <option key={m} value={m}>{m || "All markets"}</option>
          ))}
        </select>
        <select
          value={timeframe}
          onChange={(e) => setTimeframe(e.target.value)}
          className="h-8 rounded-lg border border-border/60 bg-card px-2 text-[11px]"
          aria-label="Filter by timeframe"
        >
          {TIMEFRAMES.map((t) => (
            <option key={t} value={t}>{t || "All timeframes"}</option>
          ))}
        </select>
      </div>

      {stats.isError ? (
        <p className="text-xs text-destructive">Could not load verdict stats.</p>
      ) : !stats.data ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading stats…
        </p>
      ) : stats.data.byDay.length === 0 ? (
        <p className="text-xs text-muted-foreground">No scans recorded in this window.</p>
      ) : (
        <>
          <StatsTable title="Day" rows={stats.data.byDay} />
          <StatsTable title="Prompt version" rows={stats.data.byVersion} />
          {stats.data.topSafetyReasons.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                Top safety-downgrade reasons
              </div>
              <ul className="space-y-1">
                {stats.data.topSafetyReasons.map((r) => (
                  <li key={r.reason} className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-card px-3 py-2 text-[11px]">
                    <span className="min-w-0 break-words text-muted-foreground">{r.reason}</span>
                    <span className="shrink-0 font-bold tabular-nums">{r.count}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
