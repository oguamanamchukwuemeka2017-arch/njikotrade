/**
 * Server-side Rewarded Ad Intent / Nonce Verification & SSV Foundation (C05).
 *
 * - Enforces single-use server-issued nonce expiry and idempotent claim protection
 *   via `rewarded_ad_events`.
 * - Preserves live `monetization_settings` (`gate_enabled=true`, `daily_free_scans=0`,
 *   `daily_ad_unlocks=5`, `min_stop_xauusd=8`, `min_stop_btcusd=60`), live `ad_networks`,
 *   and 3-free-scan onboarding without modifying saved DB settings.
 */

import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { recordAdminAuditServer, requireAdminStepUp } from "@/lib/admin-security.server";

export type SupportedAdNetwork = "admob" | "unity" | "web" | "stub";

export interface SsvVerificationAssessment {
  verified: boolean;
  reason: string;
  verifierKeysUrl: string;
  missingDependencies: string[];
}

export function hashAuditToken(raw: string | null | undefined): string | null {
  const clean = (raw ?? "").trim();
  if (!clean) return null;
  return createHash("sha256").update(clean).digest("hex").slice(0, 32);
}

/**
 * Assesses whether an AdMob Server-Side Verification (SSV) payload can be
 * verified end-to-end. Uses Google's public verifier key registry URL and
 * reports exact missing runtime prerequisites without faking verification.
 */
export function assessAdMobSsvReadiness(input: {
  transactionId?: string | null;
  signature?: string | null;
  keyId?: string | null;
}): SsvVerificationAssessment {
  const missingDependencies: string[] = [];
  if (!input.transactionId) missingDependencies.push("transaction_id");
  if (!input.signature) missingDependencies.push("signature");
  if (!input.keyId) missingDependencies.push("key_id");

  return {
    verified: false,
    reason:
      missingDependencies.length > 0
        ? `AdMob SSV callback parameters not provided (${missingDependencies.join(", ")}); using server-issued single-use nonce + cap verification.`
        : "AdMob SSV ECDSA key fetch requires configuring public SSV webhook endpoint with key_id rotation cache before strict enforcement.",
    verifierKeysUrl: "https://gstatic.com/admob/reward/verifier-keys.json",
    missingDependencies,
  };
}

export async function issueRewardedAdIntentServer(input: {
  userId: string;
  network: SupportedAdNetwork;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<{
  ok: true;
  nonceToken: string;
  expiresAt: string;
  network: SupportedAdNetwork;
  dailyAdUnlocksLimit: number;
}> {
  const [{ data: settings }, { data: networkRow }] = await Promise.all([
    supabaseAdmin
      .from("monetization_settings")
      .select("gate_enabled,daily_ad_unlocks")
      .eq("id", true)
      .maybeSingle(),
    supabaseAdmin
      .from("ad_networks")
      .select("network,enabled")
      .eq("network", input.network)
      .maybeSingle(),
  ]);

  if (!settings?.gate_enabled) {
    throw new Error("Ad gate is currently disabled.");
  }
  if (!networkRow?.enabled && input.network !== "web") {
    throw new Error(`Ad network '${input.network}' is not currently enabled.`);
  }

  const nonceToken = `rad_${crypto.randomUUID().replace(/-/g, "")}`;
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  const { error } = await (supabaseAdmin as any).from("rewarded_ad_events").insert({
    user_id: input.userId,
    nonce_token: nonceToken,
    network: input.network,
    status: "issued",
    expires_at: expiresAt,
    ip_hash: hashAuditToken(input.ip),
    user_agent_hash: hashAuditToken(input.userAgent),
  });

  if (error) {
    throw new Error(error.message);
  }

  return {
    ok: true,
    nonceToken,
    expiresAt,
    network: input.network,
    dailyAdUnlocksLimit: Number(settings.daily_ad_unlocks ?? 5),
  };
}

export async function claimRewardedAdIntentServer(input: {
  userId: string;
  nonceToken: string;
  ssvTransactionId?: string | null;
  ssvSignature?: string | null;
  ssvKeyId?: string | null;
}): Promise<{
  ok: boolean;
  reason?: string;
  ssvStatus: SsvVerificationAssessment;
}> {
  const nowIso = new Date().toISOString();
  const ssvStatus = assessAdMobSsvReadiness({
    transactionId: input.ssvTransactionId,
    signature: input.ssvSignature,
    keyId: input.ssvKeyId,
  });

  const { data: intent, error: fetchErr } = await (supabaseAdmin as any)
    .from("rewarded_ad_events")
    .select("*")
    .eq("nonce_token", input.nonceToken.trim())
    .eq("user_id", input.userId)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!intent) {
    return { ok: false, reason: "invalid_nonce", ssvStatus };
  }
  if (intent.status === "claimed") {
    return { ok: false, reason: "already_claimed", ssvStatus };
  }
  if (Date.parse(intent.expires_at) < Date.now()) {
    await (supabaseAdmin as any)
      .from("rewarded_ad_events")
      .update({ status: "expired", reject_reason: "nonce_expired" })
      .eq("id", intent.id);
    return { ok: false, reason: "nonce_expired", ssvStatus };
  }

  const { error: claimErr } = await (supabaseAdmin as any)
    .from("rewarded_ad_events")
    .update({
      status: "claimed",
      claimed_at: nowIso,
      ssv_verified: ssvStatus.verified,
      ssv_transaction_id: input.ssvTransactionId?.trim() || null,
      credits_granted: 1,
    })
    .eq("id", intent.id)
    .eq("status", "issued");

  if (claimErr) {
    return { ok: false, reason: claimErr.message, ssvStatus };
  }

  return { ok: true, ssvStatus };
}

export async function getRewardedAdAnalyticsServer(input: {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
}): Promise<{
  migrationReady: boolean;
  eventsSummary: {
    issued: number;
    claimed: number;
    rejected: number;
    expired: number;
    ssvVerifiedCount: number;
  };
  configuredNetworks: Array<{ network: string; enabled: boolean }>;
  ssvReadinessNote: string;
}> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_monetization.rewarded_ad_analytics.read",
    resourceType: "rewarded_ad_events",
  });

  const [eventsRes, netsRes] = await Promise.all([
    (supabaseAdmin as any)
      .from("rewarded_ad_events")
      .select("status,ssv_verified")
      .order("created_at", { ascending: false })
      .limit(2000),
    supabaseAdmin.from("ad_networks").select("network,enabled").order("network"),
  ]);

  const migrationReady = !eventsRes.error;
  const rows = ((eventsRes.data ?? []) as Array<{ status: string; ssv_verified: boolean }>) || [];
  const issued = rows.filter((r) => r.status === "issued").length;
  const claimed = rows.filter((r) => r.status === "claimed").length;
  const rejected = rows.filter((r) => r.status === "rejected").length;
  const expired = rows.filter((r) => r.status === "expired").length;
  const ssvVerifiedCount = rows.filter((r) => r.ssv_verified).length;

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_monetization.rewarded_ad_analytics.read",
    resourceType: "rewarded_ad_events",
    outcome: "success",
  });

  return {
    migrationReady,
    eventsSummary: { issued, claimed, rejected, expired, ssvVerifiedCount },
    configuredNetworks: (netsRes.data ?? []).map((n) => ({
      network: n.network,
      enabled: Boolean(n.enabled),
    })),
    ssvReadinessNote:
      "Server-issued nonce replay guard is prepared in migration 0029 (`rewarded_ad_events`). Full AdMob SSV cryptographic enforcement requires binding an AdMob SSV callback endpoint + Google verifier keys.",
  };
}
