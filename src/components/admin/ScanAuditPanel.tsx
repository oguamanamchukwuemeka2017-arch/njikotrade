import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { exportSetupsCsv, getScanDurationMetrics } from "@/lib/scan-audit.functions";

export function ScanAuditPanel() {
  const metricsFn = useServerFn(getScanDurationMetrics);
  const exportFn = useServerFn(exportSetupsCsv);
  const metrics = useQuery({ queryKey: ["admin", "scan-durations"], queryFn: () => metricsFn(), refetchInterval: 60000 });
  const download = useMutation({ mutationFn: () => exportFn(), onSuccess: ({ csv, count, missing }) => {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `njikotrade-setups-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast.success(`Exported ${count} setups`, { description: missing.length ? `Unavailable: ${missing.join(", ")}` : undefined });
  }, onError: () => toast.error("Could not export setups") });
  return <section className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-bold">Scan duration · UTC</h3>
      <Button variant="outline" size="sm" disabled={download.isPending} onClick={() => download.mutate()}>
        {download.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Export setups CSV
      </Button>
    </div>
    {metrics.isError ? <p className="text-xs text-destructive">Could not load scan timings.</p> :
      !metrics.data?.length ? <p className="text-xs text-muted-foreground">{metrics.isLoading ? "Loading timings…" : "No recorded scan timings yet."}</p> :
      <div className="overflow-x-auto"><table className="w-full text-left text-[11px] tabular-nums">
        <thead className="text-muted-foreground"><tr><th className="py-2">Day</th><th>Scans</th><th>Average</th><th>Slowest 5% avg</th></tr></thead>
        <tbody>{metrics.data.map(d => <tr key={d.day} className="border-t border-border/60"><td className="py-2">{d.day}</td><td>{d.count}</td><td>{(d.averageMs / 1000).toFixed(1)}s</td><td>{(d.slowestFivePercentMs / 1000).toFixed(1)}s</td></tr>)}</tbody>
      </table></div>}
  </section>;
}