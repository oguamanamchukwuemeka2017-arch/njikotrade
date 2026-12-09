/**
 * Shared cleanup helper for genuinely unreferenced temporary chart uploads.
 *
 * Objects referenced by `trades` (`image_url`, `trigger_proof_path`,
 * `settlement_proof_path`) or by `queued`/`running` `scan_jobs` are never
 * deleted. Only unreferenced temporary uploads are removed.
 */
export const CHART_BUCKET = "chart-uploads";

type AdminClient = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: any; error: any }>;
  storage: { from: (b: string) => { remove: (paths: string[]) => Promise<{ error: any }> } };
  from: (t: string) => any;
};

async function isChartObjectReferenced(admin: AdminClient, path: string): Promise<boolean> {
  const quoted = `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const { data: tradeRef, error: tradeErr } = await admin
    .from("trades")
    .select("id")
    .or(`image_url.eq.${quoted},trigger_proof_path.eq.${quoted},settlement_proof_path.eq.${quoted}`)
    .limit(1)
    .maybeSingle();
  if (tradeErr) throw new Error(tradeErr.message ?? "Failed to check trade chart references");
  if (tradeRef) return true;

  const { data: jobRef, error: jobErr } = await admin
    .from("scan_jobs")
    .select("id")
    .in("status", ["queued", "running"])
    .contains("input", { image_path: path })
    .limit(1)
    .maybeSingle();
  if (jobErr) throw new Error(jobErr.message ?? "Failed to check active scan job references");
  return Boolean(jobRef);
}

/** Deletes one unreferenced raw upload immediately (used when a scan fails permanently). */
export async function deleteScanImage(admin: AdminClient, path?: string | null) {
  if (!path) return;
  try {
    if (await isChartObjectReferenced(admin, path)) return;
    await admin.storage.from(CHART_BUCKET).remove([path]);
  } catch (err) {
    console.error("scan image cleanup failed", err);
  }
}

/** Sweeps unreferenced temporary uploads older than `olderThanMinutes`. */
export async function cleanupScanImages(admin: AdminClient, olderThanMinutes = 5) {
  const { data, error } = await admin.rpc("deletable_chart_objects", {
    _older_than_minutes: olderThanMinutes,
    _limit: 500,
  });
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as { path: string; bytes: number }[];
  if (rows.length === 0) return { deleted: 0, bytes_freed: 0, older_than_minutes: olderThanMinutes };

  const paths = rows.map((r) => r.path);
  const { error: rmErr } = await admin.storage.from(CHART_BUCKET).remove(paths);
  if (rmErr) throw new Error(rmErr.message);

  return {
    deleted: paths.length,
    bytes_freed: rows.reduce((s, r) => s + Number(r.bytes ?? 0), 0),
    older_than_minutes: olderThanMinutes,
  };
}
