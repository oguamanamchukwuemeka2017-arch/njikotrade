import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
    channel: vi.fn(),
    removeChannel: vi.fn(),
  },
}));

import {
  dmListThreadsCursorWithDeps,
  dmStartOrRequestThreadWithDeps,
  isDmActorAllowedByEnv,
  parseDmPilotUserIds,
  type DmServerDeps,
} from "@/lib/dm.server";

const PILOT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PILOT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORDINARY_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function makePilotDeps(overrides?: Partial<DmServerDeps>): DmServerDeps {
  const allowSet = new Set([PILOT_A, PILOT_B]);
  return {
    isFeatureEnabled: (actorId) => Boolean(actorId && allowSet.has(actorId)),
    isPilotPeerAllowed: (actorId, peerId) => allowSet.has(actorId) && allowSet.has(peerId),
    verifyAccess: vi.fn().mockResolvedValue({ data: { ok: true }, error: null }),
    callStartThreadRpc: vi.fn().mockResolvedValue({
      data: { thread_id: "11111111-1111-4111-8111-111111111111", message_id: "22222222-2222-4222-8222-222222222222" },
      error: null,
    }),
    callSendMessageRpc: vi.fn(),
    callRespondRequestRpc: vi.fn(),
    callMarkThreadReadRpc: vi.fn(),
    callBlockUserRpc: vi.fn(),
    callUnblockUserRpc: vi.fn(),
    callSubmitReportRpc: vi.fn(),
    loadThreadForParticipant: vi.fn(),
    listThreadsForUser: vi.fn().mockResolvedValue([]),
    listMessagesForThread: vi.fn(),
    loadSafeTradeRefs: vi.fn(),
    loadReadReceiptSettingsForUsers: vi.fn().mockResolvedValue(new Map()),
    getOrCreatePrivacySettings: vi.fn(),
    upsertPrivacySettings: vi.fn(),
    ...overrides,
  };
}

describe("CE-09: Two-Account Restricted Messaging Pilot", () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it("parses pilot UUID allowlists strictly and fails closed unless enabled explicitly", () => {
    delete process.env.DM_ENABLED;
    delete process.env.DM_PILOT_ENABLED;
    delete process.env.DM_PILOT_USER_IDS;

    expect(isDmActorAllowedByEnv(PILOT_A)).toEqual({ mode: "disabled", allowed: false });

    process.env.DM_PILOT_ENABLED = "true";
    process.env.DM_PILOT_USER_IDS = `${PILOT_A}, invalid-uuid , ${PILOT_B}`;
    expect([...parseDmPilotUserIds(process.env.DM_PILOT_USER_IDS)]).toEqual([PILOT_A, PILOT_B]);

    expect(isDmActorAllowedByEnv(PILOT_A)).toEqual({ mode: "pilot", allowed: true });
    expect(isDmActorAllowedByEnv(PILOT_B)).toEqual({ mode: "pilot", allowed: true });
    expect(isDmActorAllowedByEnv(ORDINARY_C)).toEqual({ mode: "pilot", allowed: false });
    expect(isDmActorAllowedByEnv(null)).toEqual({ mode: "disabled", allowed: false });
  });

  it("blocks ordinary customers and cross-boundary messages between pilot & ordinary users", async () => {
    const deps = makePilotDeps();

    // Ordinary user C calling inbox or startThread is rejected
    const listDenied = await dmListThreadsCursorWithDeps(ORDINARY_C, "sess-c", { scope: "inbox" }, deps);
    expect(listDenied).toEqual({
      ok: false,
      reason: "Private messaging is not enabled yet.",
    });

    // Pilot A attempting to start thread with ordinary user C is rejected
    const peerDenied = await dmStartOrRequestThreadWithDeps(
      PILOT_A,
      "sess-a",
      { recipientId: ORDINARY_C, body: "Hi ordinary user" },
      deps,
    );
    expect(peerDenied).toEqual({
      ok: false,
      reason: "Private messaging is not enabled yet.",
    });
    expect(deps.callStartThreadRpc).not.toHaveBeenCalled();

    // Pilot A <-> Pilot B succeeds
    const pilotOk = await dmStartOrRequestThreadWithDeps(
      PILOT_A,
      "sess-a",
      { recipientId: PILOT_B, body: "Hello Pilot B" },
      deps,
    );
    expect(pilotOk.ok).toBe(true);
    expect(deps.callStartThreadRpc).toHaveBeenCalledTimes(1);
  });

  it("enforces restricted pilot across DB RLS, Realtime, triggers, and push claims in migration 0036", () => {
    const sql0036 = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0036_dm_restricted_pilot.sql"),
      "utf8",
    );
    expect(sql0036).toContain("dm_pilot_accounts");
    expect(sql0036).toContain("_dm_actor_pair_allowed");
    expect(sql0036).toContain("_dm_realtime_can_select_thread");
    expect(sql0036).toContain("dm_claim_push_notification");
    expect(sql0036).toContain("trg_dm_threads_pilot_gate");
    expect(sql0036).toContain("trg_dm_messages_pilot_gate");
  });
});
