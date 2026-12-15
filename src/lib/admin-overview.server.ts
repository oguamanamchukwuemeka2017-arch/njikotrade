/**
 * Server-only Admin Platform Overview Metrics (C07).
 *
 * Uses `supabaseAdmin` (service_role) to report full platform counts without
 * client-RLS truncation, separating platform total trades from shared feed trades.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { recordAdminAuditServer, requireAdminStepUp } from "@/lib/admin-security.server";

export interface AdminPlatformMetricsSummary {
  totalUsers: number;
  totalTradesAll: number;
  sharedCommunityTrades: number;
  privateTradesCount: number;
  shareRatePct: number | null;
  totalScanExecutions: number;
  legacyCreditTopupsTotalCr: number;
  topCreators: Array<{
    id: string;
    handle: string | null;
    avatar_url: string | null;
    roi: number | null;
    followers_count: number | null;
    risk_per_trade_pct: number | null;
  }>;
  scopeNote: string;
}

export async function getAdminPlatformMetricsServer(input: {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
}): Promise<AdminPlatformMetricsSummary> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_overview.metrics.read",
    resourceType: "admin_overview",
  });

  const [usersRes, tradesAllRes, tradesSharedRes, scansRes, topupsRes, topCreatorsRes] =
    await Promise.all([
      supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("trades").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("trades").select("id", { count: "exact", head: true }).eq("shared", true),
      supabaseAdmin.from("credit_transactions").select("id", { count: "exact", head: true }).eq("type", "scan"),
      supabaseAdmin.from("credit_transactions").select("amount").eq("type", "topup").limit(5000),
      supabaseAdmin
        .from("profiles")
        .select("id,handle,avatar_url,roi,followers_count,risk_per_trade_pct")
        .order("roi", { ascending: false })
        .limit(5),
    ]);

  const totalUsers = usersRes.count ?? 0;
  const totalTradesAll = tradesAllRes.count ?? 0;
  const sharedCommunityTrades = tradesSharedRes.count ?? 0;
  const privateTradesCount = Math.max(0, totalTradesAll - sharedCommunityTrades);
  const shareRatePct =
    totalTradesAll > 0 ? Math.round((sharedCommunityTrades / totalTradesAll) * 1000) / 10 : null;
  const legacyCreditTopupsTotalCr = (topupsRes.data ?? []).reduce(
    (s, r) => s + Number(r.amount ?? 0),
    0,
  );

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_overview.metrics.read",
    resourceType: "admin_overview",
    outcome: "success",
  });

  return {
    totalUsers,
    totalTradesAll,
    sharedCommunityTrades,
    privateTradesCount,
    shareRatePct,
    totalScanExecutions: scansRes.count ?? 0,
    legacyCreditTopupsTotalCr,
    topCreators: (topCreatorsRes.data ?? []).map((t) => ({
      id: t.id,
      handle: t.handle,
      avatar_url: t.avatar_url,
      roi: t.roi,
      followers_count: t.followers_count,
      risk_per_trade_pct: (t as { risk_per_trade_pct?: number | null }).risk_per_trade_pct ?? null,
    })),
    scopeNote:
      "Platform totals queried via service_role (shared + private user trades). Ordinary client-RLS queries see only shared trades plus the viewer's own rows.",
  };
}
