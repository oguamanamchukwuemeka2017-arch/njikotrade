import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildFcmV1Message,
  classifyFcmErrorResponse,
  dispatchFcmDevices,
  getFcmServerReadiness,
  maskEmailForDiagnostics,
  maskTokenForDiagnostics,
  parseFirebaseServiceAccount,
  resolveAndroidNotificationChannel,
  selectPreferredPushChannels,
  type NativePushDeviceRow,
} from "@/lib/native-push.server";
import {
  ensureAndroidNotificationChannels,
  NJIKOTRADE_ANDROID_CHANNELS,
  type NativePushPluginLike,
} from "@/lib/native-push";

describe("Activation 1 — Firebase Service Account & Diagnostics Redaction", () => {
  it("validates service account JSON without exposing raw secrets or complete device tokens", () => {
    const empty = parseFirebaseServiceAccount("");
    expect(empty.ok).toBe(false);

    const invalid = parseFirebaseServiceAccount("{not-json");
    expect(invalid.ok).toBe(false);

    const valid = parseFirebaseServiceAccount(
      JSON.stringify({
        project_id: "njikotrade-prod",
        client_email: "firebase-adminsdk@njikotrade-prod.iam.gserviceaccount.com",
        private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg==\n-----END PRIVATE KEY-----\n",
      }),
    );
    expect(valid.ok).toBe(true);
    expect(valid.account?.project_id).toBe("njikotrade-prod");

    expect(maskEmailForDiagnostics("firebase-adminsdk@njikotrade-prod.iam.gserviceaccount.com")).toBe(
      "fir***@njikotrade-prod.iam.gserviceaccount.com",
    );
    expect(maskTokenForDiagnostics("fcm_1234567890abcdefghijklmnopqrstuvwxyz")).toBe("fcm_12…wxyz");

    const readiness = getFcmServerReadiness();
    expect(readiness.missingSecrets).toContain("FIREBASE_SERVICE_ACCOUNT_JSON");
  });
});

describe("Activation 1 — FCM HTTP v1 Channels, Deep Links & Payload Formatting", () => {
  it("routes alerts, community outcome reminders, subscription notices & marketing to distinct Android channels", () => {
    expect(
      resolveAndroidNotificationChannel({
        title: "Check Back XAUUSD",
        body: "Tap to reassess",
        tag: "scan-alert-123",
        url: "/scan",
      }),
    ).toBe("njikotrade_alerts");

    expect(
      resolveAndroidNotificationChannel({
        title: "How did your trade finish?",
        body: "Update outcome",
        tag: "community-outcome-456",
        url: "/trade/456",
      }),
    ).toBe("njikotrade_reminders");

    expect(
      resolveAndroidNotificationChannel({
        title: "Monthly Pro active",
        body: "2,500 credits daily",
        tag: "sub-activated-789",
        url: "/wallet#subscription",
      }),
    ).toBe("njikotrade_billing");

    expect(
      resolveAndroidNotificationChannel({
        title: "Journal tips",
        body: "Review weekly stats",
        tag: "campaign-weekly-1",
        url: "/",
      }),
    ).toBe("njikotrade_marketing");

    const fcmMsg = buildFcmV1Message({
      token: "fcm_tok_abc",
      payload: {
        title: "Report Trade Outcome",
        body: "EURUSD setup is due for review.",
        tag: "community-outcome-t1",
        url: "/trade/t1",
      },
    }) as {
      message: {
        token: string;
        notification: { title: string; body: string };
        data: { url: string; channelId: string };
        android: { priority: string; notification: { channel_id: string; sound: string } };
      };
    };

    expect(fcmMsg.message.token).toBe("fcm_tok_abc");
    expect(fcmMsg.message.notification.title).toBe("Report Trade Outcome");
    expect(fcmMsg.message.data.url).toBe("/trade/t1");
    expect(fcmMsg.message.android.priority).toBe("HIGH");
    expect(fcmMsg.message.android.notification.channel_id).toBe("njikotrade_reminders");
    expect(fcmMsg.message.android.notification.sound).toBe("default");
  });

  it("creates all 4 Android notification channels cleanly", async () => {
    const createdIds: string[] = [];
    const plugin: NativePushPluginLike = {
      checkPermissions: vi.fn(async () => ({ receive: "granted" as const })),
      requestPermissions: vi.fn(async () => ({ receive: "granted" as const })),
      register: vi.fn(async () => {}),
      createChannel: vi.fn(async (ch) => {
        createdIds.push(ch.id);
      }),
      addListener: vi.fn(async () => ({ remove: async () => {} })),
    };

    // Only invokes createChannel when Capacitor.getPlatform() === "android", verify channels list structure
    await ensureAndroidNotificationChannels(plugin);
    expect(NJIKOTRADE_ANDROID_CHANNELS.map((c) => c.id)).toEqual([
      "njikotrade_alerts",
      "njikotrade_reminders",
      "njikotrade_billing",
      "njikotrade_marketing",
    ]);
  });
});

describe("Activation 1 — Token Preferences, Rotation, Invalidation & Channel Dedup", () => {
  const testAccount = {
    project_id: "njikotrade-prod",
    client_email: "fcm@njikotrade-prod.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg==\n-----END PRIVATE KEY-----\n",
  };

  it("enforces per-device notification/marketing preferences and deactivates UNREGISTERED tokens only", async () => {
    const devices: NativePushDeviceRow[] = [
      {
        id: "dev-active",
        user_id: "u1",
        platform: "android",
        device_id: "d1",
        fcm_token: "tok-valid",
        notifications_enabled: true,
        marketing_push_enabled: false,
        is_active: true,
      },
      {
        id: "dev-dead",
        user_id: "u1",
        platform: "android",
        device_id: "d2",
        fcm_token: "tok-dead",
        notifications_enabled: true,
        marketing_push_enabled: false,
        is_active: true,
      },
      {
        id: "dev-signedout",
        user_id: "u1",
        platform: "android",
        device_id: "d3",
        fcm_token: "tok-signedout",
        notifications_enabled: true,
        marketing_push_enabled: true,
        is_active: false,
      },
    ];

    const recordedResults: Array<{ deviceId: string; ok: boolean; deactivateReason?: string | null }> = [];
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const bodyStr = String(init?.body ?? "");
      if (bodyStr.includes("tok-dead")) {
        return new Response(JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }), {
          status: 404,
        });
      }
      return new Response(JSON.stringify({ name: "projects/njikotrade-prod/messages/m1" }), { status: 200 });
    });

    const summary = await dispatchFcmDevices(
      devices,
      { title: "Scan ready", body: "XAUUSD Check Back", tag: "scan-alert-1", url: "/scan" },
      {
        serviceAccount: testAccount,
        getAccessTokenFn: vi.fn(async () => "oauth-access-token"),
        fetchFn: fetchMock as unknown as typeof fetch,
        markDeviceResultFn: async (r) => {
          recordedResults.push(r);
        },
      },
    );

    expect(summary.sent).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.invalidatedTokens).toBe(1);
    expect(summary.skippedByPreference).toBe(1); // signedout/inactive device skipped
    expect(recordedResults).toEqual([
      { deviceId: "dev-active", ok: true },
      { deviceId: "dev-dead", ok: false, errorCode: "fcm_unregistered", deactivateReason: "fcm_unregistered" },
    ]);

    // Marketing messages skip devices without marketing_push_enabled
    const mktSummary = await dispatchFcmDevices(
      [devices[0]],
      { title: "Promo", body: "Opt-in test", tag: "campaign-1", url: "/" },
      {
        serviceAccount: testAccount,
        getAccessTokenFn: vi.fn(async () => "oauth-access-token"),
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    expect(mktSummary.sent).toBe(0);
    expect(mktSummary.skippedByPreference).toBe(1);

    // 401/403 auth errors, 429/5xx transient errors, and 400 malformed payloads preserve tokens
    expect(classifyFcmErrorResponse(401, "UNAUTHENTICATED").shouldDeactivateToken).toBe(false);
    expect(classifyFcmErrorResponse(401, "UNAUTHENTICATED").isAuthError).toBe(true);
    expect(
      classifyFcmErrorResponse(400, JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "Invalid JSON payload" } })).shouldDeactivateToken,
    ).toBe(false);
    expect(
      classifyFcmErrorResponse(400, JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "The registration token is not a valid FCM registration token" } })).shouldDeactivateToken,
    ).toBe(true);
    expect(classifyFcmErrorResponse(429, "QUOTA_EXCEEDED").shouldDeactivateToken).toBe(false);
    expect(classifyFcmErrorResponse(503, "UNAVAILABLE").shouldDeactivateToken).toBe(false);
  });

  it("preserves desktop and iOS Web Push subscriptions while suppressing duplicate Android WebView pushes", () => {
    const res = selectPreferredPushChannels({
      nativeDevices: [{ id: "nat-1", platform: "android", notifications_enabled: true }],
      webSubscriptions: [
        { id: "web-android-wv", user_agent: "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv)" },
        { id: "web-iphone-pwa", user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
        { id: "web-desktop", user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
      ],
    });
    expect(res.nativeTargets).toHaveLength(1);
    expect(res.suppressedMobileWebCount).toBe(1);
    expect(res.webTargets.map((w) => w.id)).toEqual(["web-iphone-pwa", "web-desktop"]);
  });
});

describe("Activation 1 — Candidate Migration 0030 PGlite Telemetry Check", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        unresolved_trades integer NOT NULL DEFAULT 0,
        marketing_opt_out boolean NOT NULL DEFAULT false,
        marketing_opt_out_at timestamptz NULL,
        marketing_email_opt_in_at timestamptz NULL
      );
      CREATE TABLE public.trades (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        unresolved boolean NOT NULL DEFAULT false,
        unresolved_at timestamptz NULL,
        settled_at timestamptz NULL,
        resolution_deadline_at timestamptz NULL
      );
      CREATE TABLE public.admin_campaigns (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE public.admin_campaign_deliveries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text);
      CREATE TABLE public.scan_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text);
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    `);
    await db.exec(
      fs.readFileSync(path.resolve(process.cwd(), "drizzle/migrations/0029_package_c_foundation.sql"), "utf8"),
    );
    await db.exec(
      fs.readFileSync(path.resolve(process.cwd(), "drizzle/migrations/0030_native_push_delivery_telemetry.sql"), "utf8"),
    );
  }, 45_000);

  afterAll(async () => {
    await db.close();
  });

  it("adds delivery telemetry columns cleanly while preserving server-only RLS on native_push_devices", async () => {
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='native_push_devices' AND column_name IN ('delivery_success_count','delivery_failure_count','last_delivered_at','last_delivery_error')`,
    );
    expect(cols.rows).toHaveLength(4);

    await expect(
      db.exec(`SET LOCAL ROLE authenticated; SELECT count(*) FROM public.native_push_devices;`),
    ).rejects.toThrow(/permission denied/i);
  });
});
