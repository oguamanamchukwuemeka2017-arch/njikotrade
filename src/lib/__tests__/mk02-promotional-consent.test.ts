import { afterEach, describe, expect, it, vi } from "vitest";

const { sendPushToUserMock, mockTables, queryLog } = vi.hoisted(() => ({
  sendPushToUserMock: vi.fn(async (_userId: string, _payload?: unknown) => ({ sent: 1, failed: 0 })),
  mockTables: new Map<string, any[]>(),
  queryLog: [] as Array<{ table: string; op: string }>,
}));

function makeBuilder(table: string) {
  let rows = [...(mockTables.get(table) ?? [])];
  let isUpsert = false;

  const builder: any = {
    select() {
      queryLog.push({ table, op: isUpsert ? "upsert_select" : "select" });
      return builder;
    },
    eq(col: string, val: unknown) {
      rows = rows.filter((r) => r?.[col] === val);
      return builder;
    },
    in(col: string, vals: unknown[]) {
      const set = new Set(vals);
      rows = rows.filter((r) => set.has(r?.[col]));
      return builder;
    },
    gte() {
      return builder;
    },
    order() {
      return builder;
    },
    limit(n: number) {
      rows = rows.slice(0, n);
      return builder;
    },
    upsert(payload: Record<string, unknown>) {
      isUpsert = true;
      rows = [{ id: `claim-${String(payload.user_id ?? "x")}`, ...payload }];
      return builder;
    },
    then(onFulfilled: (val: { data: any[]; error: null }) => unknown) {
      return Promise.resolve({ data: rows, error: null }).then(onFulfilled);
    },
  };
  return builder;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => makeBuilder(table),
  },
}));

vi.mock("@/lib/admin-security.server", () => ({
  requireAdminStepUp: vi.fn(async () => ({ verified: true })),
  recordAdminAuditServer: vi.fn(async () => undefined),
}));

vi.mock("@/lib/push.server", () => ({
  sendPushToUser: sendPushToUserMock,
}));

import {
  checkDeliveryEligibility,
  previewCampaignAudienceServer,
  type EligibilityCheckInput,
} from "@/lib/admin-retention.server";
import {
  isPromotionalEngagementPushEnabled,
  runEngagementCampaign,
} from "@/lib/engagement.server";

describe("MK-02 Promotional Notification Consent & Engagement Pause", () => {
  const originalFlag = process.env.PROMOTIONAL_ENGAGEMENT_PUSH_ENABLED;

  afterEach(() => {
    mockTables.clear();
    queryLog.length = 0;
    sendPushToUserMock.mockClear();
    if (originalFlag === undefined) {
      delete process.env.PROMOTIONAL_ENGAGEMENT_PUSH_ENABLED;
    } else {
      process.env.PROMOTIONAL_ENGAGEMENT_PUSH_ENABLED = originalFlag;
    }
  });

  it("requires explicit push opt-in and never treats marketing_opt_out=false as push consent", () => {
    const base: EligibilityCheckInput = {
      isTransactional: false,
      isAdmin: false,
      channel: "push",
      marketingOptOut: false,
      notificationsEnabled: true,
      hasActivePushSubscription: true,
      lastDeliveredAtMs: null,
      frequencyCapHours: 24,
      quietHoursStart: 22,
      quietHoursEnd: 7,
      userLocalHour: 14,
      existingIdempotencyKeys: new Set(),
      idempotencyKey: "camp:u1:2026-12-18",
      nowMs: Date.UTC(2026, 11, 18, 14, 0, 0),
    };

    expect(checkDeliveryEligibility(base)).toEqual({
      eligible: false,
      skipReason: "missing_push_opt_in",
    });
    expect(checkDeliveryEligibility({ ...base, marketingPushOptIn: false })).toEqual({
      eligible: false,
      skipReason: "missing_push_opt_in",
    });
    expect(checkDeliveryEligibility({ ...base, marketingPushOptIn: true })).toEqual({
      eligible: true,
      skipReason: null,
    });
    expect(
      checkDeliveryEligibility({
        ...base,
        marketingPushOptIn: true,
        marketingPushUnsubscribed: true,
      }),
    ).toEqual({
      eligible: false,
      skipReason: "push_unsubscribed",
    });

    // Transactional alerts remain preserved regardless of marketing consent flags
    expect(
      checkDeliveryEligibility({
        ...base,
        isTransactional: true,
        marketingOptOut: true,
        marketingPushOptIn: false,
        marketingPushUnsubscribed: true,
      }),
    ).toEqual({
      eligible: true,
      skipReason: null,
    });
  });

  it("enforces identical explicit push/email consent and active endpoint rules in previewCampaignAudienceServer", async () => {
    const oldRegisteredAt = new Date(Date.now() - 40 * 86_400_000).toISOString();
    mockTables.set("profiles", [
      {
        id: "u-opted-in-fcm",
        handle: "optedin",
        display_name: "Opted In",
        created_at: oldRegisteredAt,
        timezone: "Africa/Lagos",
        free_scans_remaining: 3,
        onboarding_free_scans_granted: 3,
        onboarding_free_scans_used: 0,
        subscription_plan: null,
        subscription_expires_at: null,
        subscription_notifications: true,
        auto_scan_reminders: true,
        community_outcome_reminders: true,
        marketing_opt_out: false,
        marketing_email_opt_in_at: null,
        marketing_email_unsubscribed: false,
        marketing_push_opt_in: true,
        marketing_push_unsubscribed: false,
        referred_by: null,
      },
      {
        id: "u-no-optin-web",
        handle: "nooptin",
        display_name: "No Opt In",
        created_at: oldRegisteredAt,
        timezone: "Africa/Lagos",
        free_scans_remaining: 3,
        onboarding_free_scans_granted: 3,
        onboarding_free_scans_used: 0,
        subscription_plan: null,
        subscription_expires_at: null,
        subscription_notifications: true,
        auto_scan_reminders: true,
        community_outcome_reminders: true,
        marketing_opt_out: false,
        marketing_email_opt_in_at: null,
        marketing_email_unsubscribed: false,
        marketing_push_opt_in: false,
        marketing_push_unsubscribed: false,
        referred_by: null,
      },
      {
        id: "u-dead-web",
        handle: "deadweb",
        display_name: "Dead Web",
        created_at: oldRegisteredAt,
        timezone: "Africa/Lagos",
        free_scans_remaining: 3,
        onboarding_free_scans_granted: 3,
        onboarding_free_scans_used: 0,
        subscription_plan: null,
        subscription_expires_at: null,
        subscription_notifications: true,
        auto_scan_reminders: true,
        community_outcome_reminders: true,
        marketing_opt_out: false,
        marketing_email_opt_in_at: null,
        marketing_email_unsubscribed: false,
        marketing_push_opt_in: true,
        marketing_push_unsubscribed: false,
        referred_by: null,
      },
    ]);
    mockTables.set("user_roles", []);
    mockTables.set("scan_jobs", []);
    mockTables.set("trades", []);
    mockTables.set("trade_comments", []);
    mockTables.set("payment_intents", []);
    mockTables.set("admin_campaign_deliveries", []);
    mockTables.set("push_subscriptions", [
      { user_id: "u-no-optin-web", failure_count: 0 },
      { user_id: "u-dead-web", failure_count: 5 },
    ]);
    mockTables.set("native_push_devices", [
      { user_id: "u-opted-in-fcm", is_active: true, notifications_enabled: true },
    ]);

    const preview = await previewCampaignAudienceServer("admin-1", {
      segmentKey: "never_scanned",
      channel: "push",
      isTransactional: false,
      frequencyCapHours: 24,
      quietHoursStart: 22,
      quietHoursEnd: 7,
    });

    expect(preview.totalMatched).toBe(3);
    expect(preview.eligibleCount).toBe(1);
    expect(preview.skippedCount).toBe(2);
    expect(preview.skipReasons).toEqual({
      missing_push_opt_in: 1,
      no_active_push_subscription: 1,
    });
  });

  it("pauses runEngagementCampaign by default until explicitly enabled", async () => {
    delete process.env.PROMOTIONAL_ENGAGEMENT_PUSH_ENABLED;
    expect(isPromotionalEngagementPushEnabled()).toBe(false);

    mockTables.set("push_subscriptions", [{ user_id: "u1", failure_count: 0 }]);

    const res = await runEngagementCampaign("london_open");
    expect(res).toEqual({
      kind: "london_open",
      paused: true,
      reason: "promotional_push_paused_pending_explicit_consent",
      targeted: 0,
      sent: 0,
    });
    expect(sendPushToUserMock).not.toHaveBeenCalled();
    expect(queryLog).toHaveLength(0);
  });

  it("enforces explicit push opt-in and excludes non-consented, unsubscribed, dead-endpoint, and admin users when enabled", async () => {
    process.env.PROMOTIONAL_ENGAGEMENT_PUSH_ENABLED = "true";
    expect(isPromotionalEngagementPushEnabled()).toBe(true);

    mockTables.set("push_subscriptions", [
      { user_id: "u-consented-web", failure_count: 0 },
      { user_id: "u-no-optin", failure_count: 0 },
      { user_id: "u-unsub", failure_count: 0 },
      { user_id: "u-dead", failure_count: 6 },
      { user_id: "u-admin", failure_count: 0 },
    ]);
    mockTables.set("native_push_devices", [
      { user_id: "u-consented-fcm", is_active: true, notifications_enabled: true },
    ]);
    mockTables.set("profiles", [
      { id: "u-consented-web", marketing_opt_out: false, marketing_push_opt_in: true, marketing_push_unsubscribed: false },
      { id: "u-consented-fcm", marketing_opt_out: false, marketing_push_opt_in: true, marketing_push_unsubscribed: false },
      { id: "u-no-optin", marketing_opt_out: false, marketing_push_opt_in: false, marketing_push_unsubscribed: false },
      { id: "u-unsub", marketing_opt_out: false, marketing_push_opt_in: true, marketing_push_unsubscribed: true },
      { id: "u-dead", marketing_opt_out: false, marketing_push_opt_in: true, marketing_push_unsubscribed: false },
      { id: "u-admin", marketing_opt_out: false, marketing_push_opt_in: true, marketing_push_unsubscribed: false },
    ]);
    mockTables.set("user_roles", [{ user_id: "u-admin", role: "admin" }]);
    mockTables.set("trades", []);

    const res = await runEngagementCampaign("ny_open");
    expect(res).toEqual({ kind: "ny_open", targeted: 2, sent: 2 });
    expect(sendPushToUserMock.mock.calls.map((c) => c[0])).toEqual([
      "u-consented-web",
      "u-consented-fcm",
    ]);
  });
});
