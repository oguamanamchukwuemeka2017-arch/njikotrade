/**
 * Backup & Disaster Recovery Readiness Matrix & Runbook (C17).
 *
 * Provides read-only backup inventory, RPO/RTO policy documentation,
 * non-destructive restore checklist, and sanitized table count verification.
 * Never exports customer secrets, API keys, or PII.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { recordAdminAuditServer, requireAdminStepUp } from "@/lib/admin-security.server";

export interface BackupStoreInventoryItem {
  store: string;
  criticality: "critical" | "high" | "medium";
  currentBackupMechanism: string;
  estimatedRpo: string;
  estimatedRto: string;
  restoreRunbookStep: string;
}

export interface BackupDrReadinessSnapshot {
  generatedAt: string;
  tableCountsSanitized: Record<string, number>;
  storesInventory: BackupStoreInventoryItem[];
  planLimitationsNote: string;
  restoreChecklist: string[];
}

export function getBackupDrInventory(): BackupStoreInventoryItem[] {
  return [
    {
      store: "Supabase Postgres (profiles, trades, credit_transactions, payment_intents, scan_jobs, admin_*)",
      criticality: "critical",
      currentBackupMechanism:
        "Supabase platform scheduled daily backups + logical pg_dump snapshots prior to migrations (PITR requires Pro + PITR add-on).",
      estimatedRpo: "24h (scheduled daily) / <=5m if PITR add-on enabled",
      estimatedRto: "30–120 minutes (restore to isolated staging branch first, verify row counts, then promote)",
      restoreRunbookStep:
        "1) Pause reminder/cron dispatchers; 2) Restore dump into isolated staging DB; 3) Verify migration version & ledger totals; 4) Swap or replay post-cutoff payment_intents.",
    },
    {
      store: "Supabase Auth Identities (auth.users & Google OAuth links)",
      criticality: "critical",
      currentBackupMechanism: "Managed within Supabase Auth schema during project snapshot restores.",
      estimatedRpo: "24h (platform snapshot)",
      estimatedRto: "30–90 minutes alongside Postgres restore",
      restoreRunbookStep:
        "Verify auth.users count matches public.profiles and test Google OAuth callback + Resend SMTP login on staging before DNS/traffic cutover.",
    },
    {
      store: "Chart & Proof Storage (`chart-uploads`, `trade-proofs`)",
      criticality: "high",
      currentBackupMechanism:
        "Supabase Storage object storage (transitioning to dual-copy R2 manifest via C12 checkpoints).",
      estimatedRpo: "Daily bucket sync / near-real-time once C12 R2 sync runs",
      estimatedRto: "30–180 minutes depending on bucket volume",
      restoreRunbookStep:
        "Use `storage_migration_checkpoints` SHA-256 manifest to verify object integrity before updating URL bases or purging sources.",
    },
    {
      store: "Cloudflare Workers (`njikotrade`, `njikotrade-reminder-cron`) & Secrets",
      criticality: "high",
      currentBackupMechanism:
        "Git repository (`oguamanamchukwuemeka2017-arch/njikotrade`) + Wrangler config; encrypted Cloudflare secrets stored separately.",
      estimatedRpo: "Immediate (immutable Git commits + Worker versions)",
      estimatedRto: "< 5 minutes via `wrangler versions deploy` rollback",
      restoreRunbookStep:
        "Roll back to previous active Worker version in Cloudflare Dashboard / CLI; confirm all 10 runtime bindings & reminder cron triggers remain intact.",
    },
  ];
}

export async function getBackupDrReadinessServer(input: {
  actorUserId: string;
  authSessionId?: string | null;
  stepUpToken?: string | null;
}): Promise<BackupDrReadinessSnapshot> {
  await requireAdminStepUp({
    actorUserId: input.actorUserId,
    authSessionId: input.authSessionId,
    stepUpToken: input.stepUpToken,
    action: "admin_backup_dr.read",
    resourceType: "backup_dr",
  });

  const [profilesRes, tradesRes, ledgerRes, intentsRes, jobsRes] = await Promise.all([
    supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }),
    supabaseAdmin.from("trades").select("id", { count: "exact", head: true }),
    supabaseAdmin.from("credit_transactions").select("id", { count: "exact", head: true }),
    supabaseAdmin.from("payment_intents").select("id", { count: "exact", head: true }),
    supabaseAdmin.from("scan_jobs").select("id", { count: "exact", head: true }),
  ]);

  const tableCountsSanitized: Record<string, number> = {
    profiles: profilesRes.count ?? 0,
    trades: tradesRes.count ?? 0,
    credit_transactions: ledgerRes.count ?? 0,
    payment_intents: intentsRes.count ?? 0,
    scan_jobs: jobsRes.count ?? 0,
  };

  await recordAdminAuditServer({
    adminUserId: input.actorUserId,
    action: "admin_backup_dr.read",
    resourceType: "backup_dr",
    outcome: "success",
    metadata: tableCountsSanitized,
  });

  return {
    generatedAt: new Date().toISOString(),
    tableCountsSanitized,
    storesInventory: getBackupDrInventory(),
    planLimitationsNote:
      "Point-in-Time Recovery (PITR) availability depends on the active Supabase billing add-on. Until verified, plan RPO for up to 24h between scheduled dumps plus pre-migration `pg_dump` archives.",
    restoreChecklist: [
      "Verify pre-migration logical dump completed & checksummed off-host.",
      "Restore into an isolated branch/database first — never overwrite live production in-place without verification.",
      "Confirm Master Prompt v39.0, monetization_settings, and payment_intents counts match snapshot.",
      "Re-verify Cloudflare Worker bindings (`njikotrade` + `njikotrade-reminder-cron`) before restoring traffic.",
    ],
  };
}
