/**
 * Storage Migration Independence (C12) & Safe Reference-Verified Lifecycle (C13).
 *
 * Strictly dry-run by default. Never deletes live Supabase storage objects,
 * never rewrites historical `trades.image_url` records automatically, and protects
 * every chart image, proof screenshot, shared trade post, and active scan job upload.
 */

import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { recordAdminAuditServer, requireAdminStepUp } from "@/lib/admin-security.server";

export type TargetStorageProvider = "r2" | "b2" | "supabase_storage";

export interface MigrationTradeImageInput {
  id: string;
  image_url: string | null;
  settlement_proof_path?: string | null;
  shared?: boolean;
}

export interface StorageObjectEntry {
  bucket: string;
  path: string;
  sizeBytes?: number | null;
  createdAt?: string | null;
}

export interface MigrationManifestPlanItem {
  bucket: string;
  objectPath: string;
  sourceKind: "relative_storage_path" | "external_legacy_url";
  sourceUrl: string;
  targetProvider: TargetStorageProvider;
  dedupKey: string;
  protectedTradeIds: string[];
}

export interface CleanupEvaluationResult {
  candidates: StorageObjectEntry[];
  protectedObjects: Array<StorageObjectEntry & { reason: string }>;
  totalCandidateBytes: number;
  totalProtectedBytes: number;
}

export function computeContentSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function planChartMigrationManifest(input: {
  trades: readonly MigrationTradeImageInput[];
  targetProvider?: TargetStorageProvider;
}): {
  items: MigrationManifestPlanItem[];
  externalLegacyCount: number;
  relativePathCount: number;
  deduplicatedRefsCount: number;
} {
  const targetProvider = input.targetProvider ?? "r2";
  const byKey = new Map<string, MigrationManifestPlanItem>();
  let externalLegacyCount = 0;
  let relativePathCount = 0;

  const addRef = (bucket: string, rawPath: string | null | undefined, tradeId: string) => {
    const clean = (rawPath ?? "").trim();
    if (!clean) return;
    const isExternal = /^https?:\/\//i.test(clean);
    if (isExternal) externalLegacyCount += 1;
    else relativePathCount += 1;

    const dedupKey = `${bucket}:${clean}`;
    const existing = byKey.get(dedupKey);
    if (existing) {
      existing.protectedTradeIds.push(tradeId);
      return;
    }
    byKey.set(dedupKey, {
      bucket,
      objectPath: clean,
      sourceKind: isExternal ? "external_legacy_url" : "relative_storage_path",
      sourceUrl: clean,
      targetProvider,
      dedupKey,
      protectedTradeIds: [tradeId],
    });
  };

  for (const t of input.trades) {
    addRef("chart-uploads", t.image_url, t.id);
    addRef("trade-proofs", t.settlement_proof_path, t.id);
  }

  return {
    items: Array.from(byKey.values()),
    externalLegacyCount,
    relativePathCount,
    deduplicatedRefsCount: byKey.size,
  };
}

export function evaluateStorageCleanupCandidates(input: {
  objects: readonly StorageObjectEntry[];
  referencedImagePaths: Set<string>;
  referencedProofPaths: Set<string>;
  sharedTradeImagePaths: Set<string>;
  activeScanJobPaths: Set<string>;
  cutoffDays?: number;
  nowMs?: number;
}): CleanupEvaluationResult {
  const cutoffMs = (input.cutoffDays ?? 30) * 24 * 60 * 60 * 1000;
  const nowMs = input.nowMs ?? Date.now();
  const candidates: StorageObjectEntry[] = [];
  const protectedObjects: Array<StorageObjectEntry & { reason: string }> = [];
  let totalCandidateBytes = 0;
  let totalProtectedBytes = 0;

  for (const obj of input.objects) {
    const bytes = Number(obj.sizeBytes ?? 0);
    const createdMs = obj.createdAt ? Date.parse(obj.createdAt) : NaN;
    const isRecent = Number.isFinite(createdMs) && nowMs - createdMs < cutoffMs;

    if (input.referencedProofPaths.has(obj.path) || obj.bucket === "trade-proofs") {
      protectedObjects.push({ ...obj, reason: "settlement_proof_protected" });
      totalProtectedBytes += bytes;
      continue;
    }
    if (input.sharedTradeImagePaths.has(obj.path)) {
      protectedObjects.push({ ...obj, reason: "shared_community_trade" });
      totalProtectedBytes += bytes;
      continue;
    }
    if (input.referencedImagePaths.has(obj.path)) {
      protectedObjects.push({ ...obj, reason: "referenced_by_trade" });
      totalProtectedBytes += bytes;
      continue;
    }
    if (input.activeScanJobPaths.has(obj.path)) {
      protectedObjects.push({ ...obj, reason: "active_scan_job" });
      totalProtectedBytes += bytes;
      continue;
    }
    if (isRecent) {
      protectedObjects.push({ ...obj, reason: "within_retention_window" });
      totalProtectedBytes += bytes;
      continue;
    }

    candidates.push(obj);
    totalCandidateBytes += bytes;
  }

  return {
    candidates,
    protectedObjects,
    totalCandidateBytes,
    totalProtectedBytes,
  };
}

export function getStorageTargetReadiness(): {
  r2Configured: boolean;
  missingEnv: string[];
  recommendedRetentionPolicy: string[];
} {
  const missing: string[] = [];
  if (!process.env.R2_BUCKET?.trim()) missing.push("R2_BUCKET");
  if (!process.env.R2_ACCESS_KEY_ID?.trim()) missing.push("R2_ACCESS_KEY_ID");
  if (!process.env.R2_SECRET_ACCESS_KEY?.trim()) missing.push("R2_SECRET_ACCESS_KEY");
  return {
    r2Configured: missing.length === 0,
    missingEnv: missing,
    recommendedRetentionPolicy: [
      "Permanent retention: settlement_proof_path evidence and shared Community post charts.",
      "Permanent retention (or R2 cold archive): user journal charts linked to saved trades.",
      "30-day orphan cleanup window: unlinked chart-uploads not referenced by any trade or active queued/running scan job.",
    ],
  };
}

export async function previewStorageLifecycleServer(input: {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
  cutoffDays?: number;
}): Promise<{
  dryRunOnly: true;
  migrationSummary: {
    uniqueReferencedPaths: number;
    externalLegacyCount: number;
    relativePathCount: number;
    liveChartBucketObjectsSampled: number;
    missingFromLiveBucketCount: number;
  };
  cleanupSummary: {
    cutoffDays: number;
    sampledObjects: number;
    candidateCount: number;
    protectedCount: number;
    deletedCount: 0;
  };
  targetReadiness: ReturnType<typeof getStorageTargetReadiness>;
}> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_storage.lifecycle_dryrun",
    resourceType: "storage_lifecycle",
  });

  const cutoffDays = Math.max(7, Math.min(365, input.cutoffDays ?? 30));

  const [tradesRes, activeJobsRes, listRes] = await Promise.all([
    supabaseAdmin
      .from("trades")
      .select("id,image_url,settlement_proof_path,shared")
      .limit(5000),
    supabaseAdmin
      .from("scan_jobs")
      .select("input")
      .in("status", ["queued", "running"])
      .limit(1000),
    supabaseAdmin.storage.from("chart-uploads").list("", { limit: 500 }),
  ]);

  const trades = (tradesRes.data ?? []) as MigrationTradeImageInput[];
  const manifest = planChartMigrationManifest({ trades, targetProvider: "r2" });

  const referencedImagePaths = new Set<string>();
  const referencedProofPaths = new Set<string>();
  const sharedTradeImagePaths = new Set<string>();
  for (const t of trades) {
    if (t.image_url) {
      referencedImagePaths.add(t.image_url.trim());
      if (t.shared) sharedTradeImagePaths.add(t.image_url.trim());
    }
    if (t.settlement_proof_path) referencedProofPaths.add(t.settlement_proof_path.trim());
  }

  const activeScanJobPaths = new Set(
    ((activeJobsRes.data ?? []) as Array<{ input: { image_path?: string | null } | null }>)
      .map((j) => (j.input?.image_path ?? "").trim())
      .filter(Boolean),
  );

  const sampledFiles = ((listRes.data ?? []) as Array<{ name: string; created_at?: string; metadata?: { size?: number } }>).filter(
    (f) => f.name && f.name !== ".emptyFolderPlaceholder",
  );
  const objects: StorageObjectEntry[] = sampledFiles.map((f) => ({
    bucket: "chart-uploads",
    path: f.name,
    sizeBytes: Number(f.metadata?.size ?? 0),
    createdAt: f.created_at ?? null,
  }));

  const evalRes = evaluateStorageCleanupCandidates({
    objects,
    referencedImagePaths,
    referencedProofPaths,
    sharedTradeImagePaths,
    activeScanJobPaths,
    cutoffDays,
  });

  const sampledNameSet = new Set(sampledFiles.map((f) => f.name));
  const missingFromLiveBucketCount = manifest.items.filter(
    (it) => it.bucket === "chart-uploads" && !sampledNameSet.has(it.objectPath),
  ).length;

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_storage.lifecycle_dryrun",
    resourceType: "storage_lifecycle",
    outcome: "success",
    metadata: {
      cutoff_days: cutoffDays,
      sampled_objects: objects.length,
      candidate_count: evalRes.candidates.length,
      protected_count: evalRes.protectedObjects.length,
      deleted_count: 0,
    },
  });

  return {
    dryRunOnly: true,
    migrationSummary: {
      uniqueReferencedPaths: manifest.deduplicatedRefsCount,
      externalLegacyCount: manifest.externalLegacyCount,
      relativePathCount: manifest.relativePathCount,
      liveChartBucketObjectsSampled: objects.length,
      missingFromLiveBucketCount,
    },
    cleanupSummary: {
      cutoffDays,
      sampledObjects: objects.length,
      candidateCount: evalRes.candidates.length,
      protectedCount: evalRes.protectedObjects.length,
      deletedCount: 0,
    },
    targetReadiness: getStorageTargetReadiness(),
  };
}
