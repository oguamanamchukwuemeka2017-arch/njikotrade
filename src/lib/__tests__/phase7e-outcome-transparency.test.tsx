import React from "react";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  sanitizeAndValidateEvidenceBytes,
  encodeBytesToBase64,
  MAX_EVIDENCE_UPLOAD_BYTES,
} from "@/lib/outcome-evidence";
import {
  getAvailableTradeTargets,
  isVerifiedPerformanceTrade,
  resolveTradeOutcomeDisplay,
} from "@/lib/trade-outcomes";
import {
  deleteAbandonedTradeEvidenceWithDeps,
  getTradeEvidenceUrlWithDeps,
  getTradeOutcomeStatusWithDeps,
  reportTradeOutcomeWithDeps,
  uploadTradeOutcomeEvidenceWithDeps,
} from "@/lib/settlement.functions";
import {
  submitTradeOutcomeWithRetry,
  type CachedUploadedProof,
} from "@/lib/outcome-submission";

const { currentSession } = vi.hoisted(() => ({
  currentSession: { value: { user: { id: "11111111-1111-4111-8111-111111111111" } } as { user: { id: string } } | null },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => React.createElement("a", null, children),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: (opts: { mutationFn: (vars: unknown) => Promise<unknown> }) => ({
    mutate: (vars: unknown) => opts.mutationFn(vars),
    mutateAsync: opts.mutationFn,
    isPending: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), refetchQueries: vi.fn() }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn() },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => currentSession.value,
  useMyProfile: () => ({
    data: { account_size: 10000, risk_per_trade_pct: 1, account_currency: "USD", timezone: "Africa/Lagos" },
  }),
}));

vi.mock("@/lib/follow", () => ({
  useFollowMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/social", () => ({
  useLikeMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/ads", () => ({
  useAdNetworks: () => ({ data: [] }),
  usePostAdUnlockStatus: () => ({ data: { used: 0, limit: 3, remaining: 3 } }),
  useClaimPostAdUnlock: () => ({ mutateAsync: vi.fn(), isPending: false }),
  playRewardedAd: vi.fn(),
}));

vi.mock("@/lib/feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/feed")>();
  return {
    ...actual,
    useMyLikes: () => ({ data: new Set<string>() }),
  };
});

vi.mock("@/components/CreatorLink", () => ({
  CreatorLink: ({ children }: { children: React.ReactNode }) => React.createElement("span", null, children),
}));
vi.mock("@/components/CommentsSheet", () => ({ CommentsSheet: () => null }));
vi.mock("@/components/ShareSheet", () => ({ ShareSheet: () => null }));
vi.mock("@/components/MarkTriggeredControls", () => ({ MarkTriggeredControls: () => null }));
vi.mock("@/components/UnpublishPostButton", () => ({ UnpublishPostButton: () => null }));

import { TradeCard } from "@/components/TradeCard";
import type { Creator, FeedTrade } from "@/lib/feed";

const USER_1 = "11111111-1111-4111-8111-111111111111";
const USER_2 = "22222222-2222-4222-8222-222222222222";
const ADMIN_1 = "99999999-9999-4999-8999-999999999999";
const TRADE_TWO_TPS = "aaaa1111-1111-4111-8111-111111111111";
const TRADE_THREE_TPS = "aaaa2222-2222-4222-8222-222222222222";
const TRADE_HIST_VERIFIED = "aaaa3333-3333-4333-8333-333333333333";
const TRADE_LEGACY_SINGLE = "aaaa4444-4444-4444-8444-444444444444";
const TRADE_FIVE_ARG = "aaaa5555-5555-4555-8555-555555555555";
const TRADE_CLIENT_FORGED = "aaaa6666-6666-4666-8666-666666666666";

const CREATOR: Creator = {
  id: USER_1,
  handle: "joshfx",
  display_name: "Josh FX",
  avatar_url: null,
  followers_count: 120,
  win_rate: 80,
};

function makeFeedTrade(overrides: Partial<FeedTrade> = {}): FeedTrade {
  return {
    id: TRADE_TWO_TPS,
    user_id: USER_1,
    market: "Forex",
    pair: "XAUUSD",
    timeframe: "H1",
    entry: 2650,
    sl: 2640,
    tp: 2680,
    tp1: 2665,
    tp2: 2680,
    tp3: null,
    status: "graded",
    score: 78,
    unlock_cost: 50,
    likes_count: 4,
    comments_count: 1,
    trade_type: "Swing",
    created_at: new Date().toISOString(),
    scanned_at: new Date().toISOString(),
    image_url: null,
    direction: "long",
    settled_at: null,
    settlement_verified: false,
    execution_state: "OPEN",
    user_outcome: null,
    outcome_target: null,
    outcome_platform: null,
    outcome_provenance: null,
    verification_method: null,
    settlement_note: null,
    settlement_proof_path: null,
    unresolved: false,
    ...overrides,
  };
}

/** Builds a minimal valid PNG binary with optional tEXt and eXIf metadata chunks. */
function makeTestPng({ includeMetadata = false } = {}): Uint8Array {
  const ihdrData = new Uint8Array([
    0, 0, 0, 128, // width = 128
    0, 0, 0, 128, // height = 128
    8, 2, 0, 0, 0,
  ]);
  const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
    const chunk = new Uint8Array(12 + data.length);
    chunk[0] = (data.length >>> 24) & 0xff;
    chunk[1] = (data.length >>> 16) & 0xff;
    chunk[2] = (data.length >>> 8) & 0xff;
    chunk[3] = data.length & 0xff;
    for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
    chunk.set(data, 8);
    return chunk;
  };
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts: Uint8Array[] = [sig, makeChunk("IHDR", ihdrData)];
  if (includeMetadata) {
    const secretText = new TextEncoder().encode("AccountNumber\0MT5-99887766");
    parts.push(makeChunk("tEXt", secretText));
    parts.push(makeChunk("eXIf", new TextEncoder().encode("Exif\0\0secret-exif")));
  }
  parts.push(makeChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])));
  parts.push(makeChunk("IEND", new Uint8Array(0)));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Builds a minimal valid JPEG binary with optional APP1 EXIF & COM metadata segments. */
function makeTestJpeg({ includeMetadata = false } = {}): Uint8Array {
  const chunks: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  if (includeMetadata) {
    const exifPayload = new TextEncoder().encode("Exif\0\0GPS-LAT-51.5-ACCOUNT-4455");
    const app1 = new Uint8Array(4 + exifPayload.length);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    const len = 2 + exifPayload.length;
    app1[2] = (len >>> 8) & 0xff;
    app1[3] = len & 0xff;
    app1.set(exifPayload, 4);
    chunks.push(app1);

    const comPayload = new TextEncoder().encode("SecretComment");
    const com = new Uint8Array(4 + comPayload.length);
    com[0] = 0xff;
    com[1] = 0xfe;
    const comLen = 2 + comPayload.length;
    com[2] = (comLen >>> 8) & 0xff;
    com[3] = comLen & 0xff;
    com.set(comPayload, 4);
    chunks.push(com);
  }
  // SOF0 320x240
  chunks.push(new Uint8Array([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0xf0, 0x01, 0x40, 0x01, 0x01, 0x11, 0x00]));
  // SOS + scan data + EOI
  chunks.push(new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xbb, 0xff, 0xd9]));
  const total = chunks.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/** Builds a minimal valid VP8 WebP binary with optional EXIF and XMP metadata subchunks. */
function makeTestWebp({ includeMetadata = false } = {}): Uint8Array {
  const chunks: Uint8Array[] = [];
  if (includeMetadata) {
    // VP8X with EXIF (0x08) and XMP (0x04) bits set
    const vp8x = new Uint8Array(18);
    vp8x.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0], 0); // "VP8X", size=10
    vp8x[8] = 0x0c; // EXIF | XMP
    vp8x[12] = 99; vp8x[15] = 99; // 100x100 canvas
    chunks.push(vp8x);
  }
  // VP8 lossy frame chunk with 256x144 dims
  const vp8 = new Uint8Array(18);
  vp8.set([0x56, 0x50, 0x38, 0x20, 10, 0, 0, 0], 0); // "VP8 ", size=10
  vp8.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x00, 0x01, 0x90, 0x00], 8); // 256 x 144
  chunks.push(vp8);

  if (includeMetadata) {
    const exifData = new TextEncoder().encode("SecretExifInfo");
    const exifChunk = new Uint8Array(8 + exifData.length);
    exifChunk.set([0x45, 0x58, 0x49, 0x46, exifData.length, 0, 0, 0], 0); // "EXIF"
    exifChunk.set(exifData, 8);
    chunks.push(exifChunk);
  }

  const bodyLen = chunks.reduce((s, c) => s + c.length, 0);
  const riff = new Uint8Array(12 + bodyLen);
  riff.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  const riffSize = 4 + bodyLen;
  riff[4] = riffSize & 0xff;
  riff[5] = (riffSize >>> 8) & 0xff;
  riff[6] = (riffSize >>> 16) & 0xff;
  riff[7] = (riffSize >>> 24) & 0xff;
  riff.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  let pos = 12;
  for (const c of chunks) {
    riff.set(c, pos);
    pos += c.length;
  }
  return riff;
}

describe("Phase 7E: Target availability and structured outcome display", () => {
  it("shows only targets present on the original trade setup and hides TP3 when absent", () => {
    const twoTp = getAvailableTradeTargets({ tp1: 2665, tp2: 2680, tp3: null, tp: 2680 });
    expect(twoTp.options.map((o) => o.key)).toEqual(["TP1", "TP2", "MANUAL"]);
    expect(twoTp.hasTp3).toBe(false);

    const threeTp = getAvailableTradeTargets({ tp1: 2665, tp2: 2680, tp3: 2705, tp: 2680 });
    expect(threeTp.options.map((o) => o.key)).toEqual(["TP1", "TP2", "TP3", "MANUAL"]);
    expect(threeTp.hasTp3).toBe(true);

    const singleLegacy = getAvailableTradeTargets({ tp1: null, tp2: null, tp3: null, tp: 3695.5 });
    expect(singleLegacy.options.map((o) => o.key)).toEqual(["TARGET", "MANUAL"]);
    expect(singleLegacy.hasTp1).toBe(false);
    expect(singleLegacy.hasTp2).toBe(false);
    expect(singleLegacy.hasTp3).toBe(false);
    expect(singleLegacy.hasUnidentifiedTarget).toBe(true);

    expect(
      resolveTradeOutcomeDisplay(
        makeFeedTrade({
          status: "WIN",
          user_outcome: "WIN",
          outcome_target: "TARGET",
          outcome_provenance: "user_reported",
          settled_at: "2026-12-12T15:00:00Z",
          settlement_verified: false,
        }),
      ).badgeLabel,
    ).toBe("WIN — Target reached");
  });

  it("formats WIN target badges cleanly while preserving User-reported vs Verified and legacy fallbacks", () => {
    expect(
      resolveTradeOutcomeDisplay(
        makeFeedTrade({
          status: "WIN",
          user_outcome: "WIN",
          outcome_target: "TP2",
          outcome_platform: "MT5",
          outcome_provenance: "user_reported",
          settled_at: "2026-12-12T15:00:00Z",
          settlement_verified: false,
        }),
      ),
    ).toMatchObject({
      badgeKey: "WIN",
      badgeLabel: "WIN — TP2",
      outcomeTarget: "TP2",
      outcomePlatform: "MT5",
      isUserReported: true,
      isVerified: false,
    });

    expect(
      resolveTradeOutcomeDisplay(
        makeFeedTrade({
          status: "WIN",
          user_outcome: "WIN",
          outcome_target: "MANUAL",
          outcome_provenance: "user_reported",
          settled_at: "2026-12-12T15:00:00Z",
          settlement_verified: false,
        }),
      ).badgeLabel,
    ).toBe("WIN — Manually closed");

    // Historical WIN with null outcome_target stays compatible.
    expect(
      resolveTradeOutcomeDisplay(
        makeFeedTrade({
          status: "WIN",
          user_outcome: "WIN",
          outcome_target: null,
          outcome_provenance: "user_reported",
          settled_at: "2026-12-12T15:00:00Z",
        }),
      ).badgeLabel,
    ).toBe("WIN");

    // Evidence + platform on a user-reported outcome never converts it into verified performance stats.
    expect(
      isVerifiedPerformanceTrade({
        settled_at: "2026-12-12T15:00:00Z",
        settlement_verified: false,
        outcome_provenance: "user_reported",
        verification_method: "user_reported",
        status: "WIN",
      }),
    ).toBe(false);
  });

  it("renders structured badge, View Trade Evidence button only for proof_path, and hides active countdown on finalized cards", () => {
    currentSession.value = { user: { id: USER_2 } };

    // Active unsettled trade still displays entry countdown bar.
    const activeHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeFeedTrade({ execution_state: "IN_TRADE", settled_at: null }),
        creator: CREATOR,
        isUnlocked: true,
      }),
    );
    expect(activeHtml).toContain("Entry open");
    expect(activeHtml).not.toContain("View Trade Evidence");

    // Finalized trade with active timeframe window removes the entry countdown and shows evidence button + structured badge.
    const finalizedHtml = renderToStaticMarkup(
      React.createElement(TradeCard, {
        trade: makeFeedTrade({
          status: "WIN",
          user_outcome: "WIN",
          outcome_target: "TP3",
          outcome_platform: "MT5",
          outcome_provenance: "user_reported",
          settled_at: new Date().toISOString(),
          settlement_verified: false,
          settlement_proof_path: `${USER_1}/proofs/${TRADE_TWO_TPS}/proof.jpg`,
          tp3: 2705,
        }),
        creator: CREATOR,
        isUnlocked: true,
      }),
    );
    expect(finalizedHtml).toContain("WIN — TP3");
    expect(finalizedHtml).toContain("User-reported");
    expect(finalizedHtml).toContain("MetaTrader 5");
    expect(finalizedHtml).toContain("View Trade Evidence");
    expect(finalizedHtml).not.toContain("Verified");
    expect(finalizedHtml).not.toContain("Entry open");
    expect(finalizedHtml).not.toContain("Order valid");
  });
});

describe("Phase 7E: Server target enforcement, image metadata stripping & private storage signing", () => {
  beforeEach(() => {
    currentSession.value = { user: { id: USER_1 } };
  });

  it("rejects fabricating TP3 when original setup has no TP3 and rejects outcomeTarget on non-WIN actions", async () => {
    const rpcSpy = vi.fn();
    const fakeTp3 = await reportTradeOutcomeWithDeps(
      USER_1,
      { tradeId: TRADE_TWO_TPS, action: "WIN", outcomeTarget: "TP3" },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
          tp1: 2665,
          tp2: 2680,
          tp3: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(fakeTp3).toEqual({
      ok: false,
      reason: "The selected take-profit target does not exist on the original trade setup.",
    });

    const lossWithTarget = await reportTradeOutcomeWithDeps(
      USER_1,
      { tradeId: TRADE_TWO_TPS, action: "LOSS", outcomeTarget: "TP1" },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
          tp1: 2665,
          tp2: 2680,
          tp3: null,
        }),
        callReportOutcomeRpc: rpcSpy,
      },
    );
    expect(lossWithTarget).toEqual({
      ok: false,
      reason: "Profit target selection is only valid when reporting a WIN outcome.",
    });
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("strips PNG, JPEG, and WebP metadata chunks and rejects spoofed or oversized payloads", () => {
    const dirtyPng = makeTestPng({ includeMetadata: true });
    const cleanPng = sanitizeAndValidateEvidenceBytes(dirtyPng, "image/png");
    expect(cleanPng.ok).toBe(true);
    if (cleanPng.ok) {
      expect(cleanPng.metadataStripped).toBe(true);
      expect(cleanPng.width).toBe(128);
      const asText = new TextDecoder().decode(cleanPng.bytes);
      expect(asText).not.toContain("MT5-99887766");
      expect(asText).not.toContain("secret-exif");
    }

    const dirtyJpeg = makeTestJpeg({ includeMetadata: true });
    const cleanJpeg = sanitizeAndValidateEvidenceBytes(dirtyJpeg, "image/jpeg");
    expect(cleanJpeg.ok).toBe(true);
    if (cleanJpeg.ok) {
      expect(cleanJpeg.metadataStripped).toBe(true);
      expect(cleanJpeg.width).toBe(320);
      const asText = new TextDecoder().decode(cleanJpeg.bytes);
      expect(asText).not.toContain("ACCOUNT-4455");
      expect(asText).not.toContain("SecretComment");
    }

    const dirtyWebp = makeTestWebp({ includeMetadata: true });
    const cleanWebp = sanitizeAndValidateEvidenceBytes(dirtyWebp, "image/webp");
    expect(cleanWebp.ok).toBe(true);
    if (cleanWebp.ok) {
      expect(cleanWebp.metadataStripped).toBe(true);
      const asText = new TextDecoder().decode(cleanWebp.bytes);
      expect(asText).not.toContain("SecretExifInfo");
    }

    const svgSpoof = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(sanitizeAndValidateEvidenceBytes(svgSpoof, "image/png").ok).toBe(false);

    const oversized = new Uint8Array(MAX_EVIDENCE_UPLOAD_BYTES + 10);
    expect(sanitizeAndValidateEvidenceBytes(oversized, "image/png")).toEqual({
      ok: false,
      reason: "Screenshot exceeds the 5 MB limit.",
    });
  });

  it("uploads sanitized evidence to owner/trade-scoped path and blocks non-owners or settled trades", async () => {
    const uploadedPaths: Array<{ path: string; contentType: string; bytes: Uint8Array }> = [];
    const pngBase64 = encodeBytesToBase64(makeTestPng({ includeMetadata: true }));

    const okRes = await uploadTradeOutcomeEvidenceWithDeps(
      USER_1,
      { tradeId: TRADE_THREE_TPS, image_base64: pngBase64, image_mime: "image/png" },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_THREE_TPS,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
        }),
        uploadObject: async (path, bytes, contentType) => {
          uploadedPaths.push({ path, bytes, contentType });
          return { error: null };
        },
        generateObjectId: () => "evidence-01",
      },
    );
    expect(okRes).toMatchObject({
      ok: true,
      proof_path: `${USER_1}/proofs/${TRADE_THREE_TPS}/evidence-01.png`,
      mime: "image/png",
      width: 128,
      height: 128,
    });
    expect(new TextDecoder().decode(uploadedPaths[0].bytes)).not.toContain("MT5-99887766");

    const forbidden = await uploadTradeOutcomeEvidenceWithDeps(
      USER_2,
      { tradeId: TRADE_THREE_TPS, image_base64: pngBase64, image_mime: "image/png" },
      {
        loadTradeOwnerAndState: async () => ({
          id: TRADE_THREE_TPS,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
        }),
        uploadObject: async () => ({ error: null }),
      },
    );
    expect(forbidden).toEqual({
      ok: false,
      reason: "Only the trade creator can report its outcome.",
    });
  });

  it("issues signed URLs only for authorized owner or eligible settled shared Community posts", async () => {
    const proof = `${USER_1}/proofs/${TRADE_TWO_TPS}/evidence-01.png`;
    const signSpy = vi.fn().mockResolvedValue({ signedUrl: "https://signed.example/proof", error: null });

    const sharedOk = await getTradeEvidenceUrlWithDeps(
      USER_2,
      { tradeId: TRADE_TWO_TPS },
      {
        loadTradeEvidenceMeta: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          shared: true,
          unpublished_at: null,
          settled_at: "2026-12-12T15:00:00Z",
          settlement_proof_path: proof,
        }),
        createSignedEvidenceUrl: signSpy,
      },
    );
    expect(sharedOk).toEqual({ ok: true, url: "https://signed.example/proof", expiresIn: 600 });
    expect(signSpy).toHaveBeenCalledWith(proof, 600);

    const privateDenied = await getTradeEvidenceUrlWithDeps(
      USER_2,
      { tradeId: TRADE_TWO_TPS },
      {
        loadTradeEvidenceMeta: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          shared: false,
          unpublished_at: null,
          settled_at: "2026-12-12T15:00:00Z",
          settlement_proof_path: proof,
        }),
        createSignedEvidenceUrl: signSpy,
      },
    );
    expect(privateDenied).toEqual({
      ok: false,
      reason: "You are not authorized to view this trade evidence.",
    });

    const unpublishedDenied = await getTradeEvidenceUrlWithDeps(
      null,
      { tradeId: TRADE_TWO_TPS },
      {
        loadTradeEvidenceMeta: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          shared: true,
          unpublished_at: "2026-12-12T16:00:00Z",
          settled_at: "2026-12-12T15:00:00Z",
          settlement_proof_path: proof,
        }),
        createSignedEvidenceUrl: signSpy,
      },
    );
    expect(unpublishedDenied.ok).toBe(false);
  });

  it("reuses uploaded proof on retry after report failure, recovers lost commit responses without deleting committed evidence, and guards abandoned deletions", async () => {
    const proofPath = `${USER_1}/proofs/${TRADE_TWO_TPS}/retry-01.png`;
    let cached: CachedUploadedProof | null = null;

    // Case 1: Upload succeeds, reportTradeOutcome fails transiently, retry reuses exact uploaded proof_path (1 upload total).
    const uploadMock = vi.fn().mockResolvedValue({ ok: true, proof_path: proofPath });
    const reportMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: "Temporary database error" })
      .mockResolvedValueOnce({
        ok: true,
        trade_id: TRADE_TWO_TPS,
        execution_state: "IN_TRADE",
        status: "WIN",
        user_outcome: "WIN",
        outcome_target: "TP2",
        outcome_platform: "MT5",
        outcome_provenance: "user_reported",
        outcome_reported_at: "2026-12-12T20:00:00Z",
        settlement_proof_path: proofPath,
        settlement_verified: false,
      });
    const statusMock = vi.fn().mockResolvedValue({
      ok: true,
      is_final: false,
      execution_state: "IN_TRADE",
      status: "graded",
      user_outcome: null,
      outcome_target: null,
      outcome_platform: null,
      outcome_provenance: null,
      outcome_reported_at: null,
      settlement_proof_path: null,
      settlement_verified: false,
    });
    const deleteMock = vi.fn().mockResolvedValue({ ok: true, deleted: true });

    const firstAttempt = await submitTradeOutcomeWithRetry(
      {
        tradeId: TRADE_TWO_TPS,
        action: "WIN",
        outcomeTarget: "TP2",
        outcomePlatform: "MT5",
        evidence: { base64: "A".repeat(80), mime: "image/png" },
        cachedProof: cached,
        onUploadedProof: (c) => { cached = c; },
      },
      { uploadEvidence: uploadMock, reportOutcome: reportMock, checkOutcomeStatus: statusMock, deleteAbandonedProof: deleteMock },
    );
    expect(firstAttempt.ok).toBe(false);
    if (!firstAttempt.ok) cached = firstAttempt.uploadedProof;
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).not.toHaveBeenCalled();

    const retryAttempt = await submitTradeOutcomeWithRetry(
      {
        tradeId: TRADE_TWO_TPS,
        action: "WIN",
        outcomeTarget: "TP2",
        outcomePlatform: "MT5",
        evidence: { base64: "A".repeat(80), mime: "image/png" },
        cachedProof: cached,
        onUploadedProof: (c) => { cached = c; },
      },
      { uploadEvidence: uploadMock, reportOutcome: reportMock, checkOutcomeStatus: statusMock, deleteAbandonedProof: deleteMock },
    );
    expect(retryAttempt.ok).toBe(true);
    expect(uploadMock).toHaveBeenCalledTimes(1); // Reused without duplicate upload.
    expect(reportMock).toHaveBeenLastCalledWith(expect.objectContaining({ proof_path: proofPath }));

    // Case 2: Network failure after server ALREADY committed outcome -> checkOutcomeStatus recovers and NEVER deletes committed image.
    const committedStatus = vi.fn().mockResolvedValue({
      ok: true,
      is_final: true,
      execution_state: "IN_TRADE",
      status: "WIN",
      user_outcome: "WIN",
      outcome_target: "TP2",
      outcome_platform: "MT5",
      outcome_provenance: "user_reported",
      outcome_reported_at: "2026-12-12T20:01:00Z",
      settlement_proof_path: proofPath,
      settlement_verified: false,
    });
    const lostNetworkReport = vi.fn().mockRejectedValue(new Error("Failed to fetch"));
    const recoverDeleteSpy = vi.fn();

    const recovered = await submitTradeOutcomeWithRetry(
      {
        tradeId: TRADE_TWO_TPS,
        action: "WIN",
        outcomeTarget: "TP2",
        evidence: { base64: "A".repeat(80), mime: "image/png" },
        cachedProof: cached,
      },
      { uploadEvidence: uploadMock, reportOutcome: lostNetworkReport, checkOutcomeStatus: committedStatus, deleteAbandonedProof: recoverDeleteSpy },
    );
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      expect(recovered.recoveredFromCommit).toBe(true);
      expect(recovered.result.settlement_proof_path).toBe(proofPath);
    }
    expect(recoverDeleteSpy).not.toHaveBeenCalled();

    // Case 3: deleteAbandonedTradeEvidenceWithDeps refuses deleting proof referenced by a finalized trade, but allows deleting genuinely abandoned proof on unsettled trade.
    const removeSpy = vi.fn().mockResolvedValue({ error: null });
    const blockedDelete = await deleteAbandonedTradeEvidenceWithDeps(
      USER_1,
      { tradeId: TRADE_TWO_TPS, proof_path: proofPath },
      {
        loadTradeEvidenceState: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          status: "WIN",
          settled_at: "2026-12-12T20:01:00Z",
          user_outcome: "WIN",
          settlement_proof_path: proofPath,
          trigger_proof_path: null,
          image_url: null,
        }),
        removeStorageObject: removeSpy,
      },
    );
    expect(blockedDelete).toEqual({
      ok: false,
      deleted: false,
      reason: "Evidence is referenced by this trade.",
    });
    expect(removeSpy).not.toHaveBeenCalled();

    const okDelete = await deleteAbandonedTradeEvidenceWithDeps(
      USER_1,
      { tradeId: TRADE_TWO_TPS, proof_path: proofPath },
      {
        loadTradeEvidenceState: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          status: "graded",
          settled_at: null,
          user_outcome: null,
          settlement_proof_path: null,
          trigger_proof_path: null,
          image_url: null,
        }),
        removeStorageObject: removeSpy,
      },
    );
    expect(okDelete).toEqual({ ok: true, deleted: true });
    expect(removeSpy).toHaveBeenCalledWith(proofPath);

    // Authoritative status helper rejects non-owners cleanly.
    const nonOwnerStatus = await getTradeOutcomeStatusWithDeps(
      USER_2,
      { tradeId: TRADE_TWO_TPS },
      {
        loadTradeOutcomeRow: async () => ({
          id: TRADE_TWO_TPS,
          user_id: USER_1,
          status: "WIN",
          execution_state: "IN_TRADE",
          user_outcome: "WIN",
          outcome_target: "TP2",
          outcome_platform: "MT5",
          outcome_provenance: "user_reported",
          outcome_reported_at: "2026-12-12T20:01:00Z",
          settled_at: "2026-12-12T20:01:00Z",
          settlement_proof_path: proofPath,
        }),
      },
    );
    expect(nonOwnerStatus).toEqual({
      ok: false,
      reason: "Only the trade creator can report its outcome.",
    });
  });
});

describe("Phase 7E: 0020_community_outcome_transparency.sql PGlite migration", () => {
  const db = new PGlite();

  beforeAll(async () => {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;

      CREATE TYPE public.app_role AS ENUM ('admin', 'user');
      CREATE TABLE public.user_roles (
        user_id uuid PRIMARY KEY REFERENCES auth.users(id),
        role public.app_role NOT NULL
      );
      CREATE OR REPLACE FUNCTION public.has_role(_uid uuid, _role public.app_role)
      RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = _role);
      $$;

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id),
        settled_trades integer NOT NULL DEFAULT 0,
        win_rate numeric NOT NULL DEFAULT 0,
        win_streak integer NOT NULL DEFAULT 0,
        roi numeric NOT NULL DEFAULT 0,
        max_drawdown numeric NOT NULL DEFAULT 0,
        unresolved_trades integer NOT NULL DEFAULT 0,
        risk_per_trade_pct numeric NOT NULL DEFAULT 1
      );

      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        pair text NOT NULL,
        status text NOT NULL DEFAULT 'PENDING',
        shared boolean NOT NULL DEFAULT false,
        unlock_cost integer NOT NULL DEFAULT 50,
        entry numeric,
        sl numeric,
        tp numeric,
        pending_order_type text,
        pending_entry numeric,
        pending_sl numeric,
        pending_tp numeric,
        risk_reward_ratio numeric,
        scan_audit jsonb,
        image_url text,
        settled_at timestamptz,
        settlement_verified boolean NOT NULL DEFAULT false,
        settlement_proof_path text,
        settlement_note text,
        verification_method text,
        trigger_verified boolean NOT NULL DEFAULT false,
        trigger_proof_path text,
        trigger_note text,
        triggered_at timestamptz,
        unresolved boolean NOT NULL DEFAULT false,
        unresolved_at timestamptz,
        closed_at timestamptz,
        result_r numeric,
        result_currency numeric,
        CONSTRAINT trades_verification_method_check CHECK (
          verification_method IS NULL
          OR verification_method = ANY (ARRAY['screenshot'::text, 'admin_review'::text, 'self_reported'::text])
        )
      );

      CREATE OR REPLACE FUNCTION public.settle_trade(
        _trade_id uuid, _result text, _verified boolean DEFAULT false,
        _proof_path text DEFAULT NULL::text, _note text DEFAULT NULL::text
      ) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
      BEGIN NULL; END;
      $$;
      GRANT EXECUTE ON FUNCTION public.settle_trade(uuid, text, boolean, text, text) TO authenticated;

      GRANT INSERT, SELECT, UPDATE ON public.trades TO authenticated;
      GRANT ALL ON public.trades TO service_role;
      GRANT ALL ON public.profiles TO service_role;

      INSERT INTO auth.users (id) VALUES ('${USER_1}'), ('${ADMIN_1}');
      INSERT INTO public.user_roles (user_id, role) VALUES ('${ADMIN_1}', 'admin');
      INSERT INTO public.profiles (id, settled_trades, win_rate, win_streak, roi, max_drawdown, unresolved_trades, risk_per_trade_pct)
      VALUES ('${USER_1}', 1, 100.0, 1, 2.00, 0.00, 1, 1);

      INSERT INTO public.trades (
        id, user_id, pair, status, shared, risk_reward_ratio,
        settled_at, settlement_verified, verification_method
      ) VALUES (
        '${TRADE_HIST_VERIFIED}', '${USER_1}', 'EURUSD', 'WIN', true, 2.0,
        '2026-12-01T10:00:00Z', true, 'screenshot'
      );

      INSERT INTO public.trades (id, user_id, pair, status, shared, entry, sl, tp, scan_audit, unresolved) VALUES
        ('${TRADE_TWO_TPS}', '${USER_1}', 'XAUUSD', 'graded', true, 2650, 2640, 2680, '{"tp1": 2665, "tp2": 2680}'::jsonb, true),
        ('${TRADE_THREE_TPS}', '${USER_1}', 'GBPUSD', 'graded', true, 1.2500, 1.2450, 1.2600, '{"tp1": 1.2550, "tp2": 1.2600, "tp3": 1.2680}'::jsonb, false),
        ('${TRADE_LEGACY_SINGLE}', '${USER_1}', 'USDJPY', 'graded', true, 150.0, 149.5, 151.0, NULL, false),
        ('${TRADE_FIVE_ARG}', '${USER_1}', 'USDCAD', 'graded', true, 1.3500, 1.3450, 1.3600, NULL, false);
    `);

    const sql0018 = readFileSync("drizzle/migrations/0018_trade_outcome_lifecycle.sql", "utf8");
    const sql0020 = readFileSync("drizzle/migrations/0020_community_outcome_transparency.sql", "utf8");
    await db.exec(sql0018);
    await db.exec(sql0020);
  });

  afterAll(async () => {
    await db.close();
  });

  it("backfills only existing audit targets, stores outcome_target & platform cleanly, and keeps verified stats isolated", async () => {
    const backfilled = await db.query<{ tp1: string | null; tp2: string | null; tp3: string | null }>(
      `SELECT tp1::text, tp2::text, tp3::text FROM public.trades WHERE id = $1`,
      [TRADE_TWO_TPS],
    );
    expect(backfilled.rows[0]).toEqual({ tp1: "2665", tp2: "2680", tp3: null });

    // Rejects claiming TP3 when trade only has TP1/TP2.
    await expect(
      db.query(
        `SELECT public.report_trade_outcome($1, $2, 'WIN', NULL, NULL, 'TP3', NULL)`,
        [TRADE_TWO_TPS, USER_1],
      ),
    ).rejects.toThrow(/outcome_target_unavailable/);

    // Rejects outcome_target on non-WIN outcomes (LOSS/BE/VOID/OPEN/IN_TRADE).
    await expect(
      db.query(
        `SELECT public.report_trade_outcome($1, $2, 'LOSS', NULL, NULL, 'TP1', NULL)`,
        [TRADE_TWO_TPS, USER_1],
      ),
    ).rejects.toThrow(/outcome_target_not_allowed/);

    // Accepts TP3 on TRADE_THREE_TPS where tp3 genuinely exists.
    const tp3Ok = await db.query<{ report_trade_outcome: Record<string, unknown> }>(
      `SELECT public.report_trade_outcome($1, $2, 'WIN', NULL, 'Full TP3 run', 'TP3', 'TRADINGVIEW')`,
      [TRADE_THREE_TPS, USER_1],
    );
    expect(tp3Ok.rows[0].report_trade_outcome).toMatchObject({
      status: "WIN",
      outcome_target: "TP3",
      outcome_platform: "TRADINGVIEW",
      outcome_provenance: "user_reported",
      settlement_verified: false,
    });

    // Accepts TP2 + optional proof path + MT5 platform, preserving user_reported isolation.
    const proofPath = `${USER_1}/proofs/${TRADE_TWO_TPS}/proof-1.png`;
    const okRes = await db.query<{ report_trade_outcome: Record<string, unknown> }>(
      `SELECT public.report_trade_outcome($1, $2, 'WIN', $3, 'Clean TP2 hit', 'TP2', 'MT5')`,
      [TRADE_TWO_TPS, USER_1, proofPath],
    );
    expect(okRes.rows[0].report_trade_outcome).toMatchObject({
      status: "WIN",
      user_outcome: "WIN",
      outcome_target: "TP2",
      outcome_platform: "MT5",
      outcome_provenance: "user_reported",
      settlement_proof_path: proofPath,
      settlement_verified: false,
    });

    // Trigger prevents authenticated direct mutation of structured outcome fields or TP levels.
    await db.exec("BEGIN");
    await db.exec("SET LOCAL ROLE authenticated");
    await db.query(
      `UPDATE public.trades SET outcome_target = 'TP3', outcome_platform = 'TRADINGVIEW', tp3 = 2999 WHERE id = $1`,
      [TRADE_TWO_TPS],
    );
    await db.exec("COMMIT");

    const afterClient = await db.query<{
      outcome_target: string | null;
      outcome_platform: string | null;
      tp3: string | null;
      settlement_verified: boolean;
    }>(
      `SELECT outcome_target, outcome_platform, tp3::text, settlement_verified FROM public.trades WHERE id = $1`,
      [TRADE_TWO_TPS],
    );
    expect(afterClient.rows[0]).toEqual({
      outcome_target: "TP2",
      outcome_platform: "MT5",
      tp3: null,
      settlement_verified: false,
    });

    // Leaderboard statistics exclude user-reported outcome even with proof + target + platform attached.
    await db.query(`SELECT public.recompute_creator_stats($1)`, [USER_1]);
    const prof = await db.query<{ settled_trades: number; win_rate: string; roi: string }>(
      `SELECT settled_trades, win_rate::text, roi::text FROM public.profiles WHERE id = $1`,
      [USER_1],
    );
    expect(prof.rows[0]).toEqual({ settled_trades: 1, win_rate: "100.0", roi: "2.00" });

    // Legacy single-TP trade rejects TP1 fabrication and accepts neutral TARGET label.
    await expect(
      db.query(
        `SELECT public.report_trade_outcome($1, $2, 'WIN', NULL, NULL, 'TP1', NULL)`,
        [TRADE_LEGACY_SINGLE, USER_1],
      ),
    ).rejects.toThrow(/outcome_target_unavailable/);

    const legacyTargetOk = await db.query<{ report_trade_outcome: Record<string, unknown> }>(
      `SELECT public.report_trade_outcome($1, $2, 'WIN', NULL, NULL, 'TARGET', NULL)`,
      [TRADE_LEGACY_SINGLE, USER_1],
    );
    expect(legacyTargetOk.rows[0].report_trade_outcome).toMatchObject({
      status: "WIN",
      outcome_target: "TARGET",
      outcome_provenance: "user_reported",
      settlement_verified: false,
    });

    // Backward compatibility: legacy 5-argument caller works cleanly without 6th/7th arguments.
    const fiveArgOk = await db.query<{ report_trade_outcome: Record<string, unknown> }>(
      `SELECT public.report_trade_outcome($1, $2, 'WIN', NULL, '5-arg caller compat')`,
      [TRADE_FIVE_ARG, USER_1],
    );
    expect(fiveArgOk.rows[0].report_trade_outcome).toMatchObject({
      status: "WIN",
      outcome_target: null,
      outcome_platform: null,
      outcome_provenance: "user_reported",
      settlement_verified: false,
    });

    // Client INSERT protection: direct authenticated INSERT attempting to forge tp1/tp2/tp3 or scan_audit targets gets scrubbed cleanly.
    await db.exec("BEGIN");
    await db.exec("SET LOCAL ROLE authenticated");
    await db.query(
      `INSERT INTO public.trades (id, user_id, pair, status, entry, sl, tp, tp1, tp2, tp3, outcome_target, outcome_platform, scan_audit)
       VALUES ($1, $2, 'EURJPY', 'graded', 160, 159, 162, 161, 162, 165, 'TP3', 'MT5', '{"tp1": 161, "tp3": 165}'::jsonb)`,
      [TRADE_CLIENT_FORGED, USER_1],
    );
    await db.exec("COMMIT");

    const forgedRow = await db.query<{
      tp1: string | null;
      tp2: string | null;
      tp3: string | null;
      outcome_target: string | null;
      outcome_platform: string | null;
      scan_audit: Record<string, unknown> | null;
    }>(
      `SELECT tp1::text, tp2::text, tp3::text, outcome_target, outcome_platform, scan_audit FROM public.trades WHERE id = $1`,
      [TRADE_CLIENT_FORGED],
    );
    expect(forgedRow.rows[0]).toEqual({
      tp1: null,
      tp2: null,
      tp3: null,
      outcome_target: null,
      outcome_platform: null,
      scan_audit: {},
    });

    // Client attempting to claim TP3 on forged row is rejected because targets were scrubbed.
    await expect(
      db.query(
        `SELECT public.report_trade_outcome($1, $2, 'WIN', NULL, NULL, 'TP3', NULL)`,
        [TRADE_CLIENT_FORGED, USER_1],
      ),
    ).rejects.toThrow(/outcome_target_unavailable/);

    // Client UPDATE trying to tamper scan_audit->'tp3' is also blocked by guard trigger.
    await db.exec("BEGIN");
    await db.exec("SET LOCAL ROLE authenticated");
    await db.query(
      `UPDATE public.trades SET scan_audit = '{"tp3": 2999}'::jsonb WHERE id = $1`,
      [TRADE_CLIENT_FORGED],
    );
    await db.exec("COMMIT");

    await expect(
      db.query(
        `SELECT public.report_trade_outcome($1, $2, 'WIN', NULL, NULL, 'TP3', NULL)`,
        [TRADE_CLIENT_FORGED, USER_1],
      ),
    ).rejects.toThrow(/outcome_target_unavailable/);

    // Administrator outcome correction consistency (`set_trade_status`): flipping user-reported WIN—TP2 to LOSS clears outcome_target and marks admin_reviewed.
    await db.exec("BEGIN");
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [ADMIN_1]);
    await db.query(`SELECT public.set_trade_status($1, 'LOSS')`, [TRADE_TWO_TPS]);
    await db.exec("COMMIT");

    const adminUpdated = await db.query<{
      status: string;
      user_outcome: string | null;
      outcome_target: string | null;
      outcome_provenance: string | null;
      settlement_verified: boolean;
      verification_method: string | null;
    }>(
      `SELECT status, user_outcome, outcome_target, outcome_provenance, settlement_verified, verification_method FROM public.trades WHERE id = $1`,
      [TRADE_TWO_TPS],
    );
    expect(adminUpdated.rows[0]).toEqual({
      status: "LOSS",
      user_outcome: "LOSS",
      outcome_target: null,
      outcome_provenance: "admin_reviewed",
      settlement_verified: true,
      verification_method: "admin_review",
    });
  });
});
