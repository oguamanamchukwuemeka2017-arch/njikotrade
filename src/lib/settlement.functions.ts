import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  OUTCOME_PLATFORMS,
  OUTCOME_REPORT_ACTIONS,
  OUTCOME_TARGETS,
  buildTradeProofObjectPath,
  getAvailableTradeTargets,
  isDidNotTakeOutcome,
  isEligibleEntryForSettlement,
  isFinalUserOutcome,
  isPendingSetupConfirmed,
  isValidLegacyUploadObjectPath,
  isValidTradeProofObjectPath,
  normalizeOutcomePlatform,
  normalizeOutcomeTarget,
  type OutcomePlatform,
  type OutcomeReportAction,
  type OutcomeTarget,
} from "@/lib/trade-outcomes";
import {
  MAX_EVIDENCE_UPLOAD_BYTES,
  decodeBase64ToBytes,
  sanitizeAndValidateEvidenceBytes,
} from "@/lib/outcome-evidence";

const SettleInput = z.object({
  tradeId: z.string().uuid(),
  result: z.enum(["WIN", "LOSS", "BE", "VOID"]),
  note: z.string().max(300).optional(),
  proof_path: z.string().max(300).optional(),
  image_base64: z.string().optional(),
  image_mime: z.string().max(60).optional(),
});

export const ReportTradeOutcomeInput = z.object({
  tradeId: z.string().uuid(),
  action: z.enum(OUTCOME_REPORT_ACTIONS),
  note: z.string().max(300).optional(),
  proof_path: z.string().max(300).optional(),
  outcomeTarget: z.enum(OUTCOME_TARGETS).optional(),
  outcomePlatform: z.enum(OUTCOME_PLATFORMS).optional(),
});

export type ReportTradeOutcomeResult =
  | {
      ok: true;
      trade_id: string;
      execution_state: "OPEN" | "IN_TRADE";
      status: string;
      user_outcome: "WIN" | "LOSS" | "BE" | "VOID" | null;
      outcome_target: OutcomeTarget | null;
      outcome_platform: OutcomePlatform | null;
      outcome_provenance: "user_reported" | null;
      outcome_reported_at: string | null;
      settlement_proof_path: string | null;
      settlement_verified: false;
    }
  | {
      ok: false;
      reason: string;
    };

export type ReportOutcomeDeps = {
  loadTradeOwnerAndState: (tradeId: string) => Promise<{
    id: string;
    user_id: string;
    status: string;
    execution_state?: string | null;
    settled_at: string | null;
    user_outcome?: string | null;
    tp1?: number | null;
    tp2?: number | null;
    tp3?: number | null;
    tp?: number | null;
    pending_tp?: number | null;
    scan_audit?: unknown;
    scan_mode?: string | null;
    trade_bias?: string | null;
    invalidation_triggered?: boolean | null;
    source?: string | null;
    trade_type?: string | null;
    direction?: string | null;
    entry?: number | null;
    sl?: number | null;
    pending_order_type?: string | null;
    pending_entry?: number | null;
    pending_sl?: number | null;
    triggered_at?: string | null;
    trigger_verified?: boolean | null;
  } | null>;
  callReportOutcomeRpc: (args: {
    _trade_id: string;
    _user_id: string;
    _action: OutcomeReportAction;
    _proof_path: string | null;
    _note: string | null;
    _outcome_target?: OutcomeTarget | null;
    _outcome_platform?: OutcomePlatform | null;
  }) => Promise<{ data: unknown; error: { message: string } | null }>;
};

const OUTCOME_ERROR_MESSAGES: Record<string, string> = {
  not_authenticated: "Sign in to report a trade outcome.",
  invalid_outcome_action: "Invalid trade outcome action.",
  invalid_outcome_target: "Invalid profit target selection.",
  invalid_outcome_platform: "Invalid trading platform selection.",
  outcome_target_not_allowed:
    "Profit target selection is only valid when reporting a WIN outcome.",
  outcome_target_unavailable:
    "The selected take-profit target does not exist on the original trade setup.",
  outcome_platform_not_allowed:
    "Trading platform can only be set when reporting a final outcome.",
  trade_not_found: "Trade not found.",
  forbidden: "Only the trade creator can report its outcome.",
  already_settled: "An outcome has already been recorded for this trade.",
  invalid_state_transition: "This trade is already marked as in trade.",
  did_not_take_blocked_in_trade:
    "This setup is already marked Still Running (in trade); report WIN, LOSS, BREAK-EVEN, or VOID / Cancelled instead.",
  proof_not_allowed_for_execution_state:
    "Proof screenshots can only be attached when reporting a final outcome.",
  invalid_proof_path: "Proof screenshot must belong to your account and this exact trade.",
  proof_already_used: "This proof screenshot is already attached to another trade.",
  non_entry_trade_not_settleable:
    "WAIT, management, invalidated, or incomplete scans cannot be settled as an executed WIN, LOSS, or BREAK-EVEN trade.",
  pending_execution_unconfirmed:
    "Confirm that this pending setup filled (Still Running / trigger verification) before recording WIN, LOSS, or BREAK-EVEN.",
};

function friendlyOutcomeError(raw: string): string {
  for (const [code, message] of Object.entries(OUTCOME_ERROR_MESSAGES)) {
    if (raw.includes(code)) return message;
  }
  return raw;
}

/**
 * Pure server core for reporting user execution state (`OPEN` | `IN_TRADE`) or
 * user-reported final outcomes (`WIN` | `LOSS` | `BE` | `VOID`).
 */
export async function reportTradeOutcomeWithDeps(
  userId: string,
  rawInput: unknown,
  deps: ReportOutcomeDeps,
): Promise<ReportTradeOutcomeResult> {
  const data = ReportTradeOutcomeInput.parse(rawInput);
  const trade = await deps.loadTradeOwnerAndState(data.tradeId);
  if (!trade) return { ok: false, reason: OUTCOME_ERROR_MESSAGES.trade_not_found };
  if (trade.user_id !== userId) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.forbidden };
  }
  if (
    trade.settled_at ||
    trade.user_outcome ||
    ["WIN", "LOSS", "BE", "VOID"].includes(trade.status)
  ) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.already_settled };
  }

  if (
    data.action === "IN_TRADE" ||
    data.action === "WIN" ||
    data.action === "LOSS" ||
    data.action === "BE"
  ) {
    const hasEntryShape =
      "scan_mode" in trade ||
      "trade_bias" in trade ||
      "invalidation_triggered" in trade ||
      "entry" in trade ||
      "trade_type" in trade;
    if (hasEntryShape && !isEligibleEntryForSettlement(trade)) {
      return { ok: false, reason: OUTCOME_ERROR_MESSAGES.non_entry_trade_not_settleable };
    }
  }

  if (data.action === "WIN" || data.action === "LOSS" || data.action === "BE") {
    if (trade.pending_order_type != null && !isPendingSetupConfirmed(trade)) {
      return { ok: false, reason: OUTCOME_ERROR_MESSAGES.pending_execution_unconfirmed };
    }
  }

  if (
    data.action === "VOID" &&
    trade.execution_state === "IN_TRADE" &&
    isDidNotTakeOutcome({
      status: "VOID",
      user_outcome: "VOID",
      execution_state: "OPEN",
      settlement_note: data.note,
    })
  ) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.did_not_take_blocked_in_trade };
  }

  const trimmedProof = data.proof_path?.trim() || null;
  const cleanTarget = normalizeOutcomeTarget(data.outcomeTarget);
  const cleanPlatform = normalizeOutcomePlatform(data.outcomePlatform);

  if (cleanTarget) {
    if (data.action !== "WIN") {
      return {
        ok: false,
        reason: OUTCOME_ERROR_MESSAGES.outcome_target_not_allowed,
      };
    }
    const available = getAvailableTradeTargets(trade);
    const targetAllowed =
      cleanTarget === "MANUAL" ||
      (cleanTarget === "TP1" && available.hasTp1) ||
      (cleanTarget === "TP2" && available.hasTp2) ||
      (cleanTarget === "TP3" && available.hasTp3) ||
      (cleanTarget === "TARGET" && available.hasUnidentifiedTarget);
    if (!targetAllowed) {
      return {
        ok: false,
        reason: OUTCOME_ERROR_MESSAGES.outcome_target_unavailable,
      };
    }
  }

  if (cleanPlatform && !isFinalUserOutcome(data.action)) {
    return {
      ok: false,
      reason: OUTCOME_ERROR_MESSAGES.outcome_platform_not_allowed,
    };
  }

  if (trimmedProof) {
    if (!isFinalUserOutcome(data.action)) {
      return {
        ok: false,
        reason: OUTCOME_ERROR_MESSAGES.proof_not_allowed_for_execution_state,
      };
    }
    if (!isValidTradeProofObjectPath(userId, data.tradeId, trimmedProof)) {
      return { ok: false, reason: OUTCOME_ERROR_MESSAGES.invalid_proof_path };
    }
  }

  const trimmedNote = data.note?.trim() || null;
  const rpcArgs: Parameters<ReportOutcomeDeps["callReportOutcomeRpc"]>[0] = {
    _trade_id: data.tradeId,
    _user_id: userId,
    _action: data.action,
    _proof_path: trimmedProof,
    _note: trimmedNote,
  };
  if (cleanTarget) rpcArgs._outcome_target = cleanTarget;
  if (cleanPlatform) rpcArgs._outcome_platform = cleanPlatform;

  const { data: rpcData, error } = await deps.callReportOutcomeRpc(rpcArgs);

  if (error) {
    return { ok: false, reason: friendlyOutcomeError(error.message) };
  }

  const payload = (rpcData ?? {}) as {
    trade_id?: string;
    execution_state?: "OPEN" | "IN_TRADE";
    status?: string;
    user_outcome?: "WIN" | "LOSS" | "BE" | "VOID" | null;
    outcome_target?: OutcomeTarget | null;
    outcome_platform?: OutcomePlatform | null;
    outcome_provenance?: "user_reported" | null;
    outcome_reported_at?: string | null;
    settlement_proof_path?: string | null;
  };

  return {
    ok: true,
    trade_id: payload.trade_id ?? data.tradeId,
    execution_state:
      payload.execution_state ?? (data.action === "OPEN" ? "OPEN" : "IN_TRADE"),
    status: payload.status ?? data.action,
    user_outcome: payload.user_outcome ?? null,
    outcome_target: payload.outcome_target ?? cleanTarget ?? null,
    outcome_platform: payload.outcome_platform ?? cleanPlatform ?? null,
    outcome_provenance: payload.outcome_provenance ?? null,
    outcome_reported_at: payload.outcome_reported_at ?? null,
    settlement_proof_path: payload.settlement_proof_path ?? trimmedProof ?? null,
    settlement_verified: false,
  };
}

/**
 * Authenticated user-reported outcome endpoint (per-trade lifecycle).
 * Keeps user-reported outcomes strictly separate from verified performance metrics.
 */
export const reportTradeOutcome = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => ReportTradeOutcomeInput.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const outcome = await reportTradeOutcomeWithDeps(context.userId, data, {
      async loadTradeOwnerAndState(tradeId) {
        const { data: row, error } = await supabaseAdmin
          .from("trades")
          .select(
            "id,user_id,status,execution_state,settled_at,user_outcome,tp1,tp2,tp3,tp,pending_tp,scan_audit,scan_mode,trade_bias,invalidation_triggered,source,trade_type,direction,entry,sl,pending_order_type,pending_entry,pending_sl,triggered_at,trigger_verified",
          )
          .eq("id", tradeId)
          .maybeSingle();
        if (error) throw error;
        return row;
      },
      async callReportOutcomeRpc(args) {
        return supabaseAdmin.rpc("report_trade_outcome" as never, {
          _trade_id: args._trade_id,
          _user_id: args._user_id,
          _action: args._action,
          _proof_path: args._proof_path ?? undefined,
          _note: args._note ?? undefined,
          _outcome_target: args._outcome_target ?? undefined,
          _outcome_platform: args._outcome_platform ?? undefined,
        } as never);
      },
    });

    if (outcome.ok && outcome.user_outcome) {
      // Cancel obsolete dynamic reminders tied only to this closed trade while leaving
      // unrelated reminders and active Still Running trades untouched.
      try {
        const { cancelAutomaticRemindersForTrade } = await import("@/lib/scan-reminders.server");
        await cancelAutomaticRemindersForTrade({
          tradeId: data.tradeId,
          userId: context.userId,
          types: ["check_back", "setup_expiry"],
          cancelledReason: "trade_outcome_reported",
        });
      } catch {
        // Never fail a committed outcome on reminder cleanup errors.
      }

      // Inform eligible setup holders/likers once with exact-post links & self-reported label.
      void (async () => {
        const { notifyCommunityOutcomeHolders } = await import(
          "@/lib/community-outcome-notifications.server"
        );
        await notifyCommunityOutcomeHolders({
          tradeId: data.tradeId,
          ownerId: context.userId,
          result: outcome.user_outcome!,
          provenance: "user_reported",
          didNotTake: isDidNotTakeOutcome({
            status: outcome.status,
            user_outcome: outcome.user_outcome,
            execution_state: outcome.execution_state,
            settlement_note: data.note,
          }),
        });
      })().catch(() => undefined);
    }

    return outcome;
  });

export const UploadTradeOutcomeEvidenceInput = z.object({
  tradeId: z.string().uuid(),
  image_base64: z.string().min(16).max(8_000_000),
  image_mime: z.string().max(60).optional(),
});

export type UploadTradeOutcomeEvidenceResult =
  | {
      ok: true;
      proof_path: string;
      mime: string;
      width: number;
      height: number;
    }
  | {
      ok: false;
      reason: string;
    };

export type UploadEvidenceDeps = {
  loadTradeOwnerAndState: (tradeId: string) => Promise<{
    id: string;
    user_id: string;
    status: string;
    settled_at: string | null;
    user_outcome?: string | null;
  } | null>;
  uploadObject: (
    path: string,
    bytes: Uint8Array,
    contentType: string,
  ) => Promise<{ error: { message: string } | null }>;
  generateObjectId?: () => string;
};

/**
 * Pure server core for uploading optional outcome transparency evidence:
 * validates creator ownership + unsettled trade, checks magic bytes + pixel dimensions,
 * strips EXIF/IPTC/XMP metadata, and writes to private storage under `<userId>/proofs/<tradeId>/`.
 * Never invokes AI verification or charges scan credits.
 */
export async function uploadTradeOutcomeEvidenceWithDeps(
  userId: string,
  rawInput: unknown,
  deps: UploadEvidenceDeps,
): Promise<UploadTradeOutcomeEvidenceResult> {
  const data = UploadTradeOutcomeEvidenceInput.parse(rawInput);
  const trade = await deps.loadTradeOwnerAndState(data.tradeId);
  if (!trade) return { ok: false, reason: OUTCOME_ERROR_MESSAGES.trade_not_found };
  if (trade.user_id !== userId) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.forbidden };
  }
  if (
    trade.settled_at ||
    trade.user_outcome ||
    ["WIN", "LOSS", "BE", "VOID"].includes(trade.status)
  ) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.already_settled };
  }

  const decoded = decodeBase64ToBytes(data.image_base64);
  if (!decoded) {
    return { ok: false, reason: "Invalid screenshot image encoding." };
  }
  if (decoded.length > MAX_EVIDENCE_UPLOAD_BYTES) {
    return { ok: false, reason: "Screenshot exceeds the 5 MB limit." };
  }

  const sanitized = sanitizeAndValidateEvidenceBytes(decoded, data.image_mime);
  if (!sanitized.ok) {
    return { ok: false, reason: sanitized.reason };
  }

  const objId = (deps.generateObjectId?.() ?? crypto.randomUUID()).replace(/[^A-Za-z0-9_-]/g, "");
  const proofPath = buildTradeProofObjectPath(
    userId,
    data.tradeId,
    `${objId}.${sanitized.ext}`,
  );

  const { error } = await deps.uploadObject(proofPath, sanitized.bytes, sanitized.mime);
  if (error) {
    return { ok: false, reason: `Upload failed: ${error.message}` };
  }

  return {
    ok: true,
    proof_path: proofPath,
    mime: sanitized.mime,
    width: sanitized.width,
    height: sanitized.height,
  };
}

/**
 * Authenticated creator-only upload for optional trade-outcome evidence screenshots.
 */
export const uploadTradeOutcomeEvidence = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => UploadTradeOutcomeEvidenceInput.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return uploadTradeOutcomeEvidenceWithDeps(context.userId, data, {
      async loadTradeOwnerAndState(tradeId) {
        const { data: row, error } = await supabaseAdmin
          .from("trades")
          .select("id,user_id,status,settled_at,user_outcome")
          .eq("id", tradeId)
          .maybeSingle();
        if (error) throw error;
        return row;
      },
      async uploadObject(path, bytes, contentType) {
        const { error } = await supabaseAdmin.storage
          .from("chart-uploads")
          .upload(path, bytes, { contentType, upsert: false });
        return { error: error ? { message: error.message } : null };
      },
    });
  });

export const GetTradeEvidenceUrlInput = z.object({
  tradeId: z.string().uuid(),
});

export type GetTradeEvidenceUrlResult =
  | {
      ok: true;
      url: string;
      expiresIn: number;
    }
  | {
      ok: false;
      reason: string;
    };

export type GetTradeEvidenceDeps = {
  loadTradeEvidenceMeta: (tradeId: string) => Promise<{
    id: string;
    user_id: string | null;
    shared: boolean | null;
    unpublished_at: string | null;
    settled_at: string | null;
    settlement_proof_path: string | null;
  } | null>;
  createSignedEvidenceUrl: (
    path: string,
    expiresInSeconds: number,
  ) => Promise<{ signedUrl: string | null; error: string | null }>;
};

const EVIDENCE_URL_TTL_SECONDS = 600;

/**
 * Controlled evidence access resolver: keeps storage private (`public = false`) and
 * generates short-lived signed URLs solely for the trade's persisted `settlement_proof_path`
 * when either the owner or an eligible settled Community post viewer requests it.
 */
export async function getTradeEvidenceUrlWithDeps(
  viewerUserId: string | null,
  rawInput: unknown,
  deps: GetTradeEvidenceDeps,
): Promise<GetTradeEvidenceUrlResult> {
  const { tradeId } = GetTradeEvidenceUrlInput.parse(rawInput);
  const trade = await deps.loadTradeEvidenceMeta(tradeId);
  if (!trade || !trade.settlement_proof_path) {
    return { ok: false, reason: "Trade evidence screenshot is unavailable." };
  }

  const isOwner = Boolean(viewerUserId && viewerUserId === trade.user_id);
  const isEligibleCommunityPost =
    Boolean(trade.shared) && !trade.unpublished_at && Boolean(trade.settled_at);

  if (!isOwner && !isEligibleCommunityPost) {
    return { ok: false, reason: "You are not authorized to view this trade evidence." };
  }

  const proofPath = trade.settlement_proof_path.trim();
  const validScoped =
    Boolean(trade.user_id) &&
    (isValidTradeProofObjectPath(trade.user_id!, trade.id, proofPath) ||
      isValidLegacyUploadObjectPath(trade.user_id!, proofPath));
  if (!validScoped) {
    return { ok: false, reason: "Trade evidence path is invalid." };
  }

  const { signedUrl, error } = await deps.createSignedEvidenceUrl(
    proofPath,
    EVIDENCE_URL_TTL_SECONDS,
  );
  if (error || !signedUrl) {
    return { ok: false, reason: "Could not load trade evidence screenshot." };
  }

  return {
    ok: true,
    url: signedUrl,
    expiresIn: EVIDENCE_URL_TTL_SECONDS,
  };
}

/**
 * Returns a short-lived signed URL for an authorized viewer of a trade's outcome evidence.
 */
export const getTradeEvidenceUrl = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => GetTradeEvidenceUrlInput.parse(input))
  .handler(async ({ data }) => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let viewerUserId: string | null = null;
    try {
      const req = getRequest();
      const authHeader = req?.headers?.get("authorization");
      if (authHeader?.startsWith("Bearer ")) {
        const token = authHeader.slice(7).trim();
        if (token.split(".").length === 3) {
          const { data: userData } = await supabaseAdmin.auth.getUser(token);
          viewerUserId = userData?.user?.id ?? null;
        }
      }
    } catch {
      viewerUserId = null;
    }

    return getTradeEvidenceUrlWithDeps(viewerUserId, data, {
      async loadTradeEvidenceMeta(tradeId) {
        const { data: row, error } = await supabaseAdmin
          .from("trades")
          .select("id,user_id,shared,unpublished_at,settled_at,settlement_proof_path")
          .eq("id", tradeId)
          .maybeSingle();
        if (error) throw error;
        return row;
      },
      async createSignedEvidenceUrl(path, expiresIn) {
        const { data: signed, error } = await supabaseAdmin.storage
          .from("chart-uploads")
          .createSignedUrl(path, expiresIn);
        return {
          signedUrl: signed?.signedUrl ?? null,
          error: error?.message ?? null,
        };
      },
    });
  });

export const GetTradeOutcomeStatusInput = z.object({
  tradeId: z.string().uuid(),
});

export type GetTradeOutcomeStatusResult =
  | {
      ok: true;
      is_final: boolean;
      execution_state: "OPEN" | "IN_TRADE";
      status: string;
      user_outcome: "WIN" | "LOSS" | "BE" | "VOID" | null;
      outcome_target: OutcomeTarget | null;
      outcome_platform: OutcomePlatform | null;
      outcome_provenance: "user_reported" | null;
      outcome_reported_at: string | null;
      settlement_proof_path: string | null;
      settlement_verified: false;
    }
  | {
      ok: false;
      reason: string;
    };

export type TradeOutcomeStatusDeps = {
  loadTradeOutcomeRow: (tradeId: string) => Promise<{
    id: string;
    user_id: string | null;
    status: string;
    execution_state: string | null;
    user_outcome: string | null;
    outcome_target: string | null;
    outcome_platform: string | null;
    outcome_provenance: string | null;
    outcome_reported_at: string | null;
    settled_at: string | null;
    settlement_proof_path: string | null;
  } | null>;
};

/**
 * Authoritative creator-only state lookup used to reconcile ambiguous network failures
 * before retrying or cleaning up an uploaded evidence object.
 */
export async function getTradeOutcomeStatusWithDeps(
  userId: string,
  rawInput: unknown,
  deps: TradeOutcomeStatusDeps,
): Promise<GetTradeOutcomeStatusResult> {
  const { tradeId } = GetTradeOutcomeStatusInput.parse(rawInput);
  const row = await deps.loadTradeOutcomeRow(tradeId);
  if (!row) return { ok: false, reason: OUTCOME_ERROR_MESSAGES.trade_not_found };
  if (row.user_id !== userId) {
    return { ok: false, reason: OUTCOME_ERROR_MESSAGES.forbidden };
  }
  const upperStatus = row.status.toUpperCase();
  const upperUserOutcome = (row.user_outcome ?? "").toUpperCase();
  const finalCandidate = ["WIN", "LOSS", "BE", "VOID"].includes(upperUserOutcome)
    ? (upperUserOutcome as "WIN" | "LOSS" | "BE" | "VOID")
    : ["WIN", "LOSS", "BE", "VOID"].includes(upperStatus)
      ? (upperStatus as "WIN" | "LOSS" | "BE" | "VOID")
      : null;

  return {
    ok: true,
    is_final: Boolean(row.settled_at || finalCandidate),
    execution_state: row.execution_state === "IN_TRADE" ? "IN_TRADE" : "OPEN",
    status: row.status,
    user_outcome: finalCandidate,
    outcome_target: finalCandidate === "WIN" ? normalizeOutcomeTarget(row.outcome_target) : null,
    outcome_platform: normalizeOutcomePlatform(row.outcome_platform),
    outcome_provenance: row.outcome_provenance === "user_reported" ? "user_reported" : null,
    outcome_reported_at: row.outcome_reported_at,
    settlement_proof_path: row.settlement_proof_path,
    settlement_verified: false,
  };
}

/**
 * Authenticated creator lookup returning current outcome status for retry reconciliation.
 */
export const getTradeOutcomeStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => GetTradeOutcomeStatusInput.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return getTradeOutcomeStatusWithDeps(context.userId, data, {
      async loadTradeOutcomeRow(tradeId) {
        const { data: row, error } = await supabaseAdmin
          .from("trades")
          .select(
            "id,user_id,status,execution_state,user_outcome,outcome_target,outcome_platform,outcome_provenance,outcome_reported_at,settled_at,settlement_proof_path",
          )
          .eq("id", tradeId)
          .maybeSingle();
        if (error) throw error;
        return row;
      },
    });
  });

export const DeleteAbandonedTradeEvidenceInput = z.object({
  tradeId: z.string().uuid(),
  proof_path: z.string().min(10).max(300),
});

export type DeleteAbandonedEvidenceResult =
  | { ok: true; deleted: true }
  | { ok: false; deleted: false; reason: string };

export type DeleteAbandonedEvidenceDeps = {
  loadTradeEvidenceState: (tradeId: string) => Promise<{
    id: string;
    user_id: string | null;
    status: string;
    settled_at: string | null;
    user_outcome: string | null;
    settlement_proof_path: string | null;
    trigger_proof_path: string | null;
    image_url: string | null;
  } | null>;
  removeStorageObject: (path: string) => Promise<{ error: { message: string } | null }>;
};

/**
 * Deletes a genuinely abandoned temporary evidence screenshot only after verifying
 * ownership, trade-instance path binding, unsettled state, and zero trade references.
 */
export async function deleteAbandonedTradeEvidenceWithDeps(
  userId: string,
  rawInput: unknown,
  deps: DeleteAbandonedEvidenceDeps,
): Promise<DeleteAbandonedEvidenceResult> {
  const { tradeId, proof_path } = DeleteAbandonedTradeEvidenceInput.parse(rawInput);
  const cleanProof = proof_path.trim();
  if (!isValidTradeProofObjectPath(userId, tradeId, cleanProof)) {
    return { ok: false, deleted: false, reason: OUTCOME_ERROR_MESSAGES.invalid_proof_path };
  }

  const trade = await deps.loadTradeEvidenceState(tradeId);
  if (!trade) {
    return { ok: false, deleted: false, reason: OUTCOME_ERROR_MESSAGES.trade_not_found };
  }
  if (trade.user_id !== userId) {
    return { ok: false, deleted: false, reason: OUTCOME_ERROR_MESSAGES.forbidden };
  }
  if (
    trade.settlement_proof_path === cleanProof ||
    trade.trigger_proof_path === cleanProof ||
    trade.image_url === cleanProof
  ) {
    return { ok: false, deleted: false, reason: "Evidence is referenced by this trade." };
  }
  if (
    trade.settled_at ||
    trade.user_outcome ||
    ["WIN", "LOSS", "BE", "VOID"].includes(trade.status)
  ) {
    return { ok: false, deleted: false, reason: OUTCOME_ERROR_MESSAGES.already_settled };
  }

  const { error } = await deps.removeStorageObject(cleanProof);
  if (error) {
    return { ok: false, deleted: false, reason: `Cleanup failed: ${error.message}` };
  }
  return { ok: true, deleted: true };
}

/**
 * Authenticated cleanup for an abandoned outcome evidence upload on an unsettled trade.
 */
export const deleteAbandonedTradeEvidence = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => DeleteAbandonedTradeEvidenceInput.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return deleteAbandonedTradeEvidenceWithDeps(context.userId, data, {
      async loadTradeEvidenceState(tradeId) {
        const { data: row, error } = await supabaseAdmin
          .from("trades")
          .select("id,user_id,status,settled_at,user_outcome,settlement_proof_path,trigger_proof_path,image_url")
          .eq("id", tradeId)
          .maybeSingle();
        if (error) throw error;
        return row;
      },
      async removeStorageObject(path) {
        const { error } = await supabaseAdmin.storage.from("chart-uploads").remove([path]);
        return { error: error ? { message: error.message } : null };
      },
    });
  });

type Verdict = {
  verified: boolean;
  reason: string;
  detected_pair?: string | null;
  detected_direction?: string | null;
  detected_profit?: string | null;
};

/** Vision check: does this screenshot actually show a closed profit on this trade? */
async function verifyWinScreenshot(
  trade: { pair: string; direction: string | null; entry: number | null; tp: number | null; timeframe: string },
  image: { base64: string; mime: string },
): Promise<Verdict> {
  const { resolveGeminiKey } = await import("@/lib/gemini-key.server");
  const { keys: geminiKeys } = await resolveGeminiKey();
  if (geminiKeys.length === 0) return { verified: false, reason: "Verification service unavailable — try again shortly." };

  const { geminiChat, GRADING_MODELS } = await import("@/lib/gemini-fetch.server");
  const call = await geminiChat(
    {
      messages: [
        {
          role: "system",
          content:
            "You verify trading profit screenshots (MT4/MT5/broker/exchange). Broker symbols may carry suffixes (EURUSDm, XAUUSD.a) — treat them as the same pair. Respond with STRICT JSON only: {\"verified\":boolean,\"reason\":string,\"detected_pair\":string|null,\"detected_direction\":string|null,\"detected_profit\":string|null}. Set verified=true ONLY if the screenshot clearly shows (a) the same instrument as the claimed trade, (b) the same direction when a direction is visible, and (c) a positive/profitable result for that position. If the image is unreadable, shows a loss, or shows a different instrument, set verified=false and explain briefly in reason.",
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "Claimed trade:\n" +
                JSON.stringify(trade, null, 2) +
                "\nVerify the attached screenshot against it.",
            },
            { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.base64}` } },
          ],
        },
      ],
      response_format: { type: "json_object" },
    },
    { apiKey: geminiKeys, models: GRADING_MODELS, timeoutMs: 60_000, attemptsPerModel: 3 },
  );

  if (!call.ok) {
    if (call.status === 429) return { verified: false, reason: "Verification is busy right now — try again in a moment." };
    return { verified: false, reason: "Could not verify the screenshot — try a clearer image." };
  }

  const json = call.body as { choices?: { message?: { content?: string } }[] };
  const raw = (json.choices?.[0]?.message?.content ?? "")
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/, "")
    .trim();
  try {
    const parsed = JSON.parse(raw) as Verdict;
    return {
      verified: !!parsed.verified,
      reason: parsed.reason || (parsed.verified ? "Verified" : "Screenshot did not match this trade."),
      detected_pair: parsed.detected_pair ?? null,
      detected_direction: parsed.detected_direction ?? null,
      detected_profit: parsed.detected_profit ?? null,
    };
  } catch {
    return { verified: false, reason: "Could not read the screenshot — upload a clearer profit screenshot." };
  }
}

/**
 * Creator-only settlement. Wins must pass screenshot verification before the
 * trade (and therefore the creator's stats) records a win.
 */
export const settleTrade = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => SettleInput.parse(input))
  .handler(async ({ data, context }) => {
    const { data: trade, error: tradeErr } = await context.supabase
      .from("trades")
      .select(
        "id,user_id,pair,timeframe,direction,entry,sl,tp,tp1,tp2,settled_at,scan_mode,trade_bias,invalidation_triggered,source,trade_type,pending_order_type,pending_entry,pending_sl,pending_tp,execution_state,triggered_at,trigger_verified,scan_audit",
      )
      .eq("id", data.tradeId)
      .maybeSingle();
    if (tradeErr) throw tradeErr;
    if (!trade) return { ok: false as const, reason: "Trade not found." };
    if (trade.user_id !== context.userId) return { ok: false as const, reason: "Only the creator can settle this trade." };
    if (trade.settled_at) return { ok: false as const, reason: "This trade is already settled." };

    if (data.result === "WIN" || data.result === "LOSS" || data.result === "BE") {
      if (!isEligibleEntryForSettlement(trade)) {
        return { ok: false as const, reason: OUTCOME_ERROR_MESSAGES.non_entry_trade_not_settleable };
      }
      if (!isPendingSetupConfirmed(trade)) {
        return { ok: false as const, reason: OUTCOME_ERROR_MESSAGES.pending_execution_unconfirmed };
      }
    }

    let verified = false;
    if (data.result === "WIN") {
      if (!data.image_base64 || !data.image_mime) {
        return { ok: false as const, reason: "A profit screenshot is required to settle a win." };
      }
      const verdict = await verifyWinScreenshot(
        {
          pair: trade.pair,
          direction: trade.direction,
          entry: trade.entry,
          tp: trade.tp,
          timeframe: trade.timeframe,
        },
        { base64: data.image_base64, mime: data.image_mime },
      );
      if (!verdict.verified) return { ok: false as const, reason: verdict.reason };
      verified = true;
    }

    const cleanProofPath = data.proof_path?.trim() || undefined;
    if (
      cleanProofPath &&
      !isValidTradeProofObjectPath(context.userId, data.tradeId, cleanProofPath) &&
      !isValidLegacyUploadObjectPath(context.userId, cleanProofPath)
    ) {
      return { ok: false as const, reason: "Invalid proof screenshot path." };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("settle_trade_verified", {
      _trade_id: data.tradeId,
      _user_id: context.userId,
      _result: data.result,
      _verified: verified,
      _proof_path: cleanProofPath,
      _note: data.note ?? undefined,
    });
    if (error) return { ok: false as const, reason: friendlyOutcomeError(error.message) };

    try {
      const { cancelAutomaticRemindersForTrade } = await import("@/lib/scan-reminders.server");
      await cancelAutomaticRemindersForTrade({
        tradeId: data.tradeId,
        userId: context.userId,
        types: ["check_back", "setup_expiry"],
      });
    } catch {
      // Reminder cleanup must not fail settlement.
    }

    // Tell everyone holding this setup how it closed using shared dedup + exact-post pipeline.
    void notifyHolders(data.tradeId, data.result, context.userId, verified).catch(() => undefined);

    return { ok: true as const, result: data.result, verified };
  });

async function notifyHolders(
  tradeId: string,
  result: "WIN" | "LOSS" | "BE" | "VOID",
  ownerId: string,
  verified: boolean,
) {
  const { notifyCommunityOutcomeHolders } = await import(
    "@/lib/community-outcome-notifications.server"
  );
  await notifyCommunityOutcomeHolders({
    tradeId,
    ownerId,
    result,
    provenance: verified ? "screenshot_verified" : "user_reported",
  });
}
