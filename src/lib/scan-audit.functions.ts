import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { csvCell, dailyDurations, EXPORT_COLUMNS, isExportableSetup, setupExportValues, verdictStats } from "@/lib/scan-audit";

async function authorize(client: any, userId: string) {
  const { data, error } = await client.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (error || data !== true) throw new Error("Admin access required");
}

export const getScanDurationMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await authorize(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const rows: any[] = [];
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabaseAdmin.from("trades").select("id,created_at,scanned_at,scan_duration_ms")
        .gte("scanned_at", since).not("scan_duration_ms", "is", null).order("id").range(offset, offset + 999);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 1000) break;
    }
    return dailyDurations(rows);
  });

/**
 * Read-only verdict rollup for the admin "Scan stats" tab: per day (last 14
 * days) and per prompt version, with the most common safety-downgrade
 * reasons. Optional market / timeframe filters.
 */
export const getScanStats = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { market?: string; timeframe?: string } = {}) => input ?? {})
  .handler(async ({ context, data }) => {
    await authorize(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const since = new Date(Date.now() - 14 * 86400000).toISOString();
    const rows: any[] = [];
    for (let offset = 0; ; offset += 1000) {
      let query = supabaseAdmin.from("trades")
        .select("id,created_at,scanned_at,market,timeframe,trade_bias,pending_order_type,scan_audit")
        .gte("scanned_at", since).order("id").range(offset, offset + 999);
      if (data.market) query = query.eq("market", data.market);
      if (data.timeframe) query = query.eq("timeframe", data.timeframe);
      const { data: page, error } = await query;
      if (error) throw error;
      rows.push(...page);
      if (page.length < 1000) break;
    }
    return verdictStats(rows);
  });

export const exportSetupsCsv = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await authorize(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const lines = [EXPORT_COLUMNS.map(csvCell).join(",")];
    const ids = new Map<string, string>();
    const now = Date.now();
    let count = 0;
    let missingHistory = false;
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabaseAdmin.from("trades")
        .select("id,user_id,created_at,scanned_at,pair,timeframe,trade_type,trade_bias,confidence_pct,gates_passed,gates,entry,sl,tp,pending_order_type,pending_entry,pending_sl,pending_tp,management_next_check,entry_window_minutes,status,settled_at,verification_method,settlement_verified,risk_reward_ratio,scan_audit,scan_mode")
        .eq("scan_mode", "entry").order("id").range(offset, offset + 499);
      if (error) throw error;
      const qualifying = data.filter(t => isExportableSetup(t, now));
      const tradeIds = qualifying.map(t => t.id);
      const outcomes = tradeIds.length ? await supabaseAdmin.from("scan_outcomes")
        .select("trade_id,outcome,evaluated_at,manual").in("trade_id", tradeIds) : { data: [], error: null };
      if (outcomes.error) throw outcomes.error;
      const byTrade = new Map((outcomes.data ?? []).map(o => [o.trade_id, o]));
      for (const row of qualifying) {
        let id = ids.get(row.user_id);
        if (!id) { id = crypto.randomUUID(); ids.set(row.user_id, id); }
        missingHistory ||= row.scan_audit == null;
        lines.push(setupExportValues(row, id, byTrade.get(row.id)).map(csvCell).join(","));
        count++;
      }
      if (data.length < 500) break;
    }
    return { csv: "\uFEFF" + lines.join("\r\n"), count,
      missing: missingHistory ? ["Historical account type", "Historical active model", "Historical kill zone", "Historical order type/entry-zone edges", "Historical TP1", "Historical safety-check reason", "Historical retry used"] : [] };
  });