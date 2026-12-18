import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildFcmV1Message,
  classifyFcmErrorResponse,
  deactivateNativePushDeviceServer,
  dispatchFcmDevices,
  getFcmServerReadiness,
  listActiveNativePushDevicesForUsers,
  maskEmailForDiagnostics,
  maskTokenForDiagnostics,
  parseFirebaseServiceAccount,
  registerNativePushDeviceServer,
  resolveAndroidNotificationChannel,
  selectPreferredPushChannels,
  type NativePushDeviceRow,
} from "@/lib/native-push.server";
import {
  deactivateCurrentNativePushDevice,
  enableNativePushFromSettings,
  ensureAndroidNotificationChannels,
  getNativePushReadiness,
  initializeNativePushListeners,
  LEGACY_ANDROID_CHANNEL_IDS,
  NJIKOTRADE_ANDROID_CHANNELS,
  resetNativePushStateForTests,
  sanitizeNativePushDiagnostic,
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
    ).toBe("njikotrade_alerts_v2");

    expect(
      resolveAndroidNotificationChannel({
        title: "How did your trade finish?",
        body: "Update outcome",
        tag: "community-outcome-456",
        url: "/trade/456",
      }),
    ).toBe("njikotrade_reminders_v2");

    expect(
      resolveAndroidNotificationChannel({
        title: "Monthly Pro active",
        body: "2,500 credits daily",
        tag: "sub-activated-789",
        url: "/wallet#subscription",
      }),
    ).toBe("njikotrade_billing_v2");

    expect(
      resolveAndroidNotificationChannel({
        title: "Journal tips",
        body: "Review weekly stats",
        tag: "campaign-weekly-1",
        url: "/",
      }),
    ).toBe("njikotrade_marketing_v2");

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
        android: {
          priority: string;
          ttl?: string;
          notification: {
            channel_id: string;
            sound?: string;
            click_action?: string;
            visibility?: string;
            default_sound: boolean;
            default_vibrate_timings: boolean;
            notification_priority?: string;
          };
        };
        apns?: { headers?: Record<string, string> };
      };
    };

    expect(fcmMsg.message.token).toBe("fcm_tok_abc");
    expect(fcmMsg.message.notification.title).toBe("Report Trade Outcome");
    expect(fcmMsg.message.data.url).toBe("/trade/t1");
    expect(fcmMsg.message.android.priority).toBe("HIGH");
    expect(fcmMsg.message.android.ttl).toBeUndefined();
    expect(fcmMsg.message.android.notification.channel_id).toBe("njikotrade_reminders_v2");
    expect(fcmMsg.message.android.notification.sound).toBeUndefined();
    expect(fcmMsg.message.android.notification.click_action).toBeUndefined();
    expect(fcmMsg.message.android.notification.visibility).toBeUndefined();
    expect(fcmMsg.message.android.notification.default_sound).toBe(true);
    expect(fcmMsg.message.android.notification.default_vibrate_timings).toBe(true);
    expect(fcmMsg.message.android.notification.notification_priority).toBeUndefined();
    expect(fcmMsg.message.apns?.headers).toBeUndefined();
  });

  it("migrates legacy Android channels to v2 system-default sound channels without missing res/raw/default", async () => {
    const createdIds: string[] = [];
    const deletedIds: string[] = [];
    const plugin: NativePushPluginLike = {
      checkPermissions: vi.fn(async () => ({ receive: "granted" as const })),
      requestPermissions: vi.fn(async () => ({ receive: "granted" as const })),
      register: vi.fn(async () => {}),
      deleteChannel: vi.fn(async ({ id }) => {
        deletedIds.push(id);
      }),
      createChannel: vi.fn(async (ch) => {
        createdIds.push(ch.id);
      }),
      addListener: vi.fn(async () => ({ remove: async () => {} })),
    };

    await ensureAndroidNotificationChannels(plugin, "android");
    expect(deletedIds).toEqual([...LEGACY_ANDROID_CHANNEL_IDS]);
    expect(createdIds).toEqual([
      "njikotrade_alerts_v2",
      "njikotrade_reminders_v2",
      "njikotrade_billing_v2",
      "njikotrade_marketing_v2",
    ]);
    for (const ch of NJIKOTRADE_ANDROID_CHANNELS) {
      expect(ch.sound).toBeUndefined();
    }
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

describe("Android FCM Client Registration Reliability & Safeguards", () => {
  function createMockPlugin() {
    const listeners = new Map<string, Array<(payload: Record<string, unknown>) => unknown>>();
    const removedCount = { value: 0 };
    const plugin: NativePushPluginLike = {
      checkPermissions: vi.fn(async () => ({ receive: "granted" as const })),
      requestPermissions: vi.fn(async () => ({ receive: "granted" as const })),
      register: vi.fn(async () => {}),
      createChannel: vi.fn(async () => {}),
      deleteChannel: vi.fn(async () => {}),
      addListener: vi.fn(async (eventName, cb) => {
        const list = listeners.get(eventName) ?? [];
        list.push(cb);
        listeners.set(eventName, list);
        return {
          remove: async () => {
            removedCount.value += 1;
            const current = listeners.get(eventName) ?? [];
            listeners.set(
              eventName,
              current.filter((fn) => fn !== cb),
            );
          },
        };
      }),
    };
    const emit = async (eventName: string, payload: Record<string, unknown>) => {
      const current = [...(listeners.get(eventName) ?? [])];
      await Promise.all(current.map((cb) => cb(payload)));
    };
    const listenerCount = (eventName: string) => (listeners.get(eventName) ?? []).length;
    return { plugin, emit, listenerCount, removedCount };
  }

  it("waits for async registration event AND server persistence before confirming active: true", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const persisted: Array<unknown> = [];
    let resolvedBeforeToken = false;

    const p = initializeNativePushListeners(
      { userId: "user-1", requestIfPrompt: true },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-abc",
        loadPlugin: async () => mock.plugin,
        registerDevice: vi.fn(async (args) => {
          persisted.push(args.data);
          return { ok: true, deviceId: "dev-abc" };
        }) as never,
      },
    ).then((r) => {
      resolvedBeforeToken = persisted.length === 0;
      return r;
    });

    await vi.waitFor(() => {
      expect(mock.plugin.register).toHaveBeenCalledTimes(1);
    });
    expect(persisted).toHaveLength(0);

    await mock.emit("registration", { value: "fcm_token_very_long_1234567890abcdef" });
    const res = await p;

    expect(resolvedBeforeToken).toBe(false);
    expect(res.active).toBe(true);
    expect(res.syncedDeviceId).toBe("dev-abc");
    expect(persisted).toEqual([
      {
        platform: "android",
        deviceId: "dev-abc",
        fcmToken: "fcm_token_very_long_1234567890abcdef",
        attemptSeq: expect.any(Number),
      },
    ]);
  });

  it("surfaces Firebase registrationError promptly and calls onError without hanging", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const onError = vi.fn();

    const p = initializeNativePushListeners(
      { userId: "user-1", onError },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-1",
        loadPlugin: async () => mock.plugin,
        registerDevice: vi.fn() as never,
        registrationTimeoutMs: 5_000,
      },
    );

    await vi.waitFor(() => {
      expect(mock.plugin.register).toHaveBeenCalledTimes(1);
    });
    await mock.emit("registrationError", { error: "SERVICE_NOT_AVAILABLE" });

    const res = await p;
    expect(res.active).toBe(false);
    expect(res.errorCode).toBe("fcm_registration_failed");
    expect(res.reason).toContain("SERVICE_NOT_AVAILABLE");
    expect(onError).toHaveBeenCalledWith("SERVICE_NOT_AVAILABLE");
  });

  it("fails cleanly on registration timeout and ignores late registration callbacks after timeout", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const registerDevice = vi.fn(async () => ({ ok: true, deviceId: "dev-timeout" }));

    const res = await initializeNativePushListeners(
      { userId: "user-timeout" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-timeout",
        loadPlugin: async () => mock.plugin,
        registerDevice: registerDevice as never,
        registrationTimeoutMs: 30,
      },
    );

    expect(res.active).toBe(false);
    expect(res.errorCode).toBe("registration_timeout");
    expect(registerDevice).not.toHaveBeenCalled();

    // Late registration callback after timeout must NOT persist token
    await mock.emit("registration", { value: "late_fcm_token_after_timeout_1234567890" });
    expect(registerDevice).not.toHaveBeenCalled();
  });

  it("surfaces server persistence failures and redacts sensitive tokens from diagnostics", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const rawToken = "fcm_secret_token_abcdefghijklmnopqrstuvwxyz_999999";
    const registerDevice = vi.fn(async () => {
      throw new Error(`persist failed for ${rawToken} by admin@njikotrade.com`);
    });

    const p = initializeNativePushListeners(
      { userId: "user-srv-fail" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-srv",
        loadPlugin: async () => mock.plugin,
        registerDevice: registerDevice as never,
      },
    );

    await vi.waitFor(() => {
      expect(mock.plugin.register).toHaveBeenCalledTimes(1);
    });
    await mock.emit("registration", { value: rawToken });

    const res = await p;
    expect(res.active).toBe(false);
    expect(res.errorCode).toBe("server_registration_failed");
    expect(res.reason).not.toContain(rawToken);
    expect(res.reason).not.toContain("admin@njikotrade.com");
    expect(sanitizeNativePushDiagnostic("bearer eyJhbGciOi.payload123.sig456", "err")).toBe(
      "bearer [redacted-jwt]",
    );
  });

  it("deduplicates concurrent activation attempts and preserves singleton listener ownership", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const registerDevice = vi.fn(async () => ({ ok: true, deviceId: "dev-dedup" }));

    const p1 = initializeNativePushListeners(
      { userId: "user-same" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-dedup",
        loadPlugin: async () => mock.plugin,
        registerDevice: registerDevice as never,
      },
    );
    const p2 = initializeNativePushListeners(
      { userId: "user-same" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-dedup",
        loadPlugin: async () => mock.plugin,
        registerDevice: registerDevice as never,
      },
    );

    await vi.waitFor(() => {
      expect(mock.plugin.register).toHaveBeenCalledTimes(1);
    });
    expect(mock.listenerCount("registration")).toBe(1);

    await mock.emit("registration", { value: "fcm_token_singleton_0123456789abcdef" });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.active).toBe(true);
    expect(r2.active).toBe(true);
    expect(registerDevice).toHaveBeenCalledTimes(1);
  });

  it("returns permission_denied cleanly when Android notifications are denied", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    mock.plugin.checkPermissions = vi.fn(async () => ({ receive: "prompt" as const }));
    mock.plugin.requestPermissions = vi.fn(async () => ({ receive: "denied" as const }));

    const res = await initializeNativePushListeners(
      { userId: "user-denied", requestIfPrompt: true },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-denied",
        loadPlugin: async () => mock.plugin,
        registerDevice: vi.fn() as never,
      },
    );

    expect(res.active).toBe(false);
    expect(res.permission).toBe("denied");
    expect(res.errorCode).toBe("permission_denied");
    expect(mock.plugin.register).not.toHaveBeenCalled();
  });

  it("handles account switching and sign-out cleanup, ignoring late callbacks after sign-out", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const registerDevice = vi.fn(async () => ({ ok: true, deviceId: "dev-acct" }));
    const deactivateDevice = vi.fn(async () => ({ ok: true }));

    // Simulate previous user stored in localStorage
    const store = new Map<string, string>([["njiko:native_push_uid", "user-old"]]);
    const origWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };

    try {
      const p1 = initializeNativePushListeners(
        { userId: "user-new" },
        {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          getDeviceId: () => "dev-acct",
          loadPlugin: async () => mock.plugin,
          registerDevice: registerDevice as never,
          deactivateDevice: deactivateDevice as never,
        },
      );

      await vi.waitFor(() => {
        expect(mock.plugin.register).toHaveBeenCalledTimes(1);
      });
      // Switching from user-old to user-new deactivated previous binding before re-registering
      expect(deactivateDevice).toHaveBeenCalledWith({
        data: { deviceId: "dev-acct", reason: "account_switch" },
      });

      // User signs out before FCM token returns
      await deactivateCurrentNativePushDevice({
        isNativePlatform: () => true,
        getDeviceId: () => "dev-acct",
        deactivateDevice: deactivateDevice as never,
      });

      // Late token callback after sign-out must NOT register device
      await mock.emit("registration", { value: "fcm_token_after_signout_1234567890" });
      expect(registerDevice).not.toHaveBeenCalled();
      expect(mock.listenerCount("registration")).toBe(0);

      // Clean up pending promise safely
      await expect(Promise.race([p1, Promise.resolve("pending")])).resolves.toBeDefined();
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it("synchronizes preferences only after successful device registration and displays clear failure messages", async () => {
    const syncPrefsSpy = vi.fn(async () => ({ ok: true }));
    const failedOutcome = await enableNativePushFromSettings(
      { userId: "u1", notificationsEnabled: true, marketingPushEnabled: false },
      {
        initializeFn: async () => ({
          active: false,
          cleanup: () => {},
          reason: "Firebase registration failed.",
        }),
        syncPrefsFn: syncPrefsSpy,
      },
    );
    expect(failedOutcome).toEqual({ ok: false, message: "Firebase registration failed." });
    expect(syncPrefsSpy).not.toHaveBeenCalled();

    const thrownOutcome = await enableNativePushFromSettings(
      { userId: "u1", notificationsEnabled: true, marketingPushEnabled: false },
      {
        initializeFn: async () => {
          throw new Error("Bridge call failed");
        },
        syncPrefsFn: syncPrefsSpy,
      },
    );
    expect(thrownOutcome).toEqual({ ok: false, message: "Bridge call failed" });
    expect(syncPrefsSpy).not.toHaveBeenCalled();

    const successOutcome = await enableNativePushFromSettings(
      { userId: "u1", notificationsEnabled: true, marketingPushEnabled: true },
      {
        initializeFn: async () => ({
          active: true,
          permission: "granted",
          cleanup: () => {},
        }),
        syncPrefsFn: syncPrefsSpy,
      },
    );
    expect(successOutcome).toEqual({
      ok: true,
      message: "Native Android notifications active",
    });
    expect(syncPrefsSpy).toHaveBeenCalledTimes(1);
    expect(syncPrefsSpy).toHaveBeenCalledWith({
      notificationsEnabled: true,
      marketingPushEnabled: true,
    });
  });

  it("does not report android/app/google-services.json as a missing prerequisite in getNativePushReadiness", () => {
    const readiness = getNativePushReadiness();
    expect(readiness.missingPrerequisites).not.toContain(
      "android/app/google-services.json + Firebase Cloud Messaging v1 service account",
    );
  });

  it("aborts in-flight register request on server timeout, sign-out, and account switch and fences timed-out attemptSeq", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const observedSignals: AbortSignal[] = [];
    const deactivateCalls: Array<unknown> = [];

    const hangingRegister = vi.fn((args: { signal?: AbortSignal }) => {
      if (args.signal) observedSignals.push(args.signal);
      return new Promise(() => {});
    });
    const deactivateDevice = vi.fn(async (args) => {
      deactivateCalls.push(args.data);
      return { ok: true };
    });

    const pTimeout = initializeNativePushListeners(
      { userId: "user-abort-1" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-abort",
        loadPlugin: async () => mock.plugin,
        registerDevice: hangingRegister as never,
        deactivateDevice: deactivateDevice as never,
        serverTimeoutMs: 25,
      },
    );

    await vi.waitFor(() => expect(mock.plugin.register).toHaveBeenCalledTimes(1));
    void mock.emit("registration", { value: "fcm_tok_abort_timeout_1234567890" });
    const timeoutRes = await pTimeout;
    expect(timeoutRes.active).toBe(false);
    expect(timeoutRes.errorCode).toBe("server_registration_timeout");
    expect(observedSignals[0]?.aborted).toBe(true);
    expect(
      deactivateCalls.some(
        (c: any) => c?.reason === "client_timeout" && typeof c?.attemptSeq === "number",
      ),
    ).toBe(true);

    // Account switch A -> B aborts Account A's in-flight server request cleanly
    resetNativePushStateForTests();
    observedSignals.length = 0;
    const pA = initializeNativePushListeners(
      { userId: "acct-A" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-switch",
        loadPlugin: async () => mock.plugin,
        registerDevice: hangingRegister as never,
        deactivateDevice: deactivateDevice as never,
        serverTimeoutMs: 5_000,
      },
    );
    await vi.waitFor(() => expect(mock.plugin.register).toHaveBeenCalledTimes(2));
    void mock.emit("registration", { value: "fcm_tok_switch_abort_1234567890" });
    await vi.waitFor(() => expect(observedSignals).toHaveLength(1));
    expect(observedSignals[0].aborted).toBe(false);

    // Trigger account switch before Account A finishes
    const resolvedB = vi.fn(async () => ({ ok: true, deviceId: "dev-switch" }));
    const pB = initializeNativePushListeners(
      { userId: "acct-B" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-switch",
        loadPlugin: async () => mock.plugin,
        registerDevice: resolvedB as never,
        deactivateDevice: deactivateDevice as never,
      },
    );

    expect(observedSignals[0].aborted).toBe(true);
    const resA = await pA;
    expect(resA.active).toBe(false);
    expect(resA.errorCode).toBe("cancelled");

    await vi.waitFor(() => expect(mock.plugin.register).toHaveBeenCalledTimes(3));
    await mock.emit("registration", { value: "fcm_tok_switch_acctB_1234567890" });
    const resB = await pB;
    expect(resB.active).toBe(true);

    // Sign-out aborts an active in-flight server request cleanly
    resetNativePushStateForTests();
    observedSignals.length = 0;
    const pSignout = initializeNativePushListeners(
      { userId: "acct-signout" },
      {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        getDeviceId: () => "dev-signout",
        loadPlugin: async () => mock.plugin,
        registerDevice: hangingRegister as never,
        deactivateDevice: deactivateDevice as never,
        serverTimeoutMs: 5_000,
      },
    );
    await vi.waitFor(() => expect(mock.plugin.register).toHaveBeenCalledTimes(4));
    void mock.emit("registration", { value: "fcm_tok_signout_abort_1234567890" });
    await vi.waitFor(() => expect(observedSignals).toHaveLength(1));
    await deactivateCurrentNativePushDevice({
      isNativePlatform: () => true,
      getDeviceId: () => "dev-signout",
      deactivateDevice: deactivateDevice as never,
    });
    expect(observedSignals[0].aborted).toBe(true);
    const resSignout = await pSignout;
    expect(resSignout.active).toBe(false);
    expect(resSignout.errorCode).toBe("cancelled");
  });

  it("warns loudly and flushes pending timeout fence on retry when server timeout cancellation fails", async () => {
    resetNativePushStateForTests();
    const mock = createMockPlugin();
    const store = new Map<string, string>();
    const origWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };

    try {
      const deactivateFail = vi.fn(async () => {
        throw new Error("network unreachable");
      });
      const hangingRegister = vi.fn(() => new Promise(() => {}));

      const p1 = initializeNativePushListeners(
        { userId: "u-unconfirmed" },
        {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          getDeviceId: () => "dev-unconf",
          getSessionId: () => "sess-111",
          loadPlugin: async () => mock.plugin,
          registerDevice: hangingRegister as never,
          deactivateDevice: deactivateFail as never,
          serverTimeoutMs: 20,
        },
      );

      await vi.waitFor(() => expect(mock.plugin.register).toHaveBeenCalledTimes(1));
      void mock.emit("registration", { value: "fcm_tok_unconfirmed_fence_123456" });
      const res1 = await p1;
      expect(res1.active).toBe(false);
      expect(res1.errorCode).toBe("server_registration_timeout_unconfirmed");
      expect(res1.reason).toContain("could not confirm server cancellation");
      expect(store.get("njiko:pending_timeout_fence:u-unconfirmed")).toBeTruthy();

      // Another user signing in on the same device must NOT consume or flush u-unconfirmed's fence
      const deactivateOther = vi.fn(async () => ({ ok: true }));
      const registerOther = vi.fn(async () => ({ ok: true, deviceId: "dev-unconf" }));
      const pOther = initializeNativePushListeners(
        { userId: "u-other" },
        {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          getDeviceId: () => "dev-unconf",
          getSessionId: () => "sess-222",
          loadPlugin: async () => mock.plugin,
          registerDevice: registerOther as never,
          deactivateDevice: deactivateOther as never,
        },
      );
      await vi.waitFor(() => expect(mock.plugin.register).toHaveBeenCalledTimes(2));
      expect(deactivateOther).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ reason: "client_timeout" }) }),
      );
      expect(store.get("njiko:pending_timeout_fence:u-unconfirmed")).toBeTruthy();
      await mock.emit("registration", { value: "fcm_tok_other_user_123456" });
      expect((await pOther).active).toBe(true);

      // Simulate cold restart (only localStorage retained): original user + same session flushes pending fence,
      // and monotonic sequence stays strictly higher across restarts
      const priorSeq = Number(store.get("njiko:native_push_seq"));
      resetNativePushStateForTests();
      const deactivateOk = vi.fn(async () => ({ ok: true }));
      const registerOk = vi.fn(async () => ({ ok: true, deviceId: "dev-unconf" }));
      const p2 = initializeNativePushListeners(
        { userId: "u-unconfirmed" },
        {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          getDeviceId: () => "dev-unconf",
          getSessionId: () => "sess-111",
          loadPlugin: async () => mock.plugin,
          registerDevice: registerOk as never,
          deactivateDevice: deactivateOk as never,
        },
      );
      await vi.waitFor(() => expect(mock.plugin.register).toHaveBeenCalledTimes(3));
      expect(deactivateOk).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ deviceId: "dev-unconf", reason: "client_timeout" }),
        }),
      );
      expect(store.get("njiko:pending_timeout_fence:u-unconfirmed")).toBeUndefined();
      await mock.emit("registration", { value: "fcm_tok_recovered_fence_123456" });
      const res2 = await p2;
      expect(res2.active).toBe(true);
      expect(Number(store.get("njiko:native_push_seq"))).toBeGreaterThan(priorSeq);

      // Private-message FCM payload redacts sensitive message body on lock screen
      const privMsg = buildFcmV1Message({
        token: "fcm_tok_priv",
        payload: {
          title: "Sarah sent you a message",
          body: "Secret balance details $9999",
          tag: "dm-thread-1",
          url: "/messages/1",
          isPrivateMessage: true,
        },
      }) as { message: { notification: { title: string; body: string } } };
      expect(privMsg.message.notification.title).toBe("NjikoTrade");
      expect(privMsg.message.notification.body).toBe(
        "You have a new private message. Open NjikoTrade to view.",
      );
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });
});

describe("Server Fenced RPC Adapters", () => {
  it("forwards sessionId and attemptSeq to Postgres RPCs and fails closed on rejection", async () => {
    const rpcSpy = vi.fn(async (fn: string, params: Record<string, unknown>) => {
      if (fn === "register_native_push_device_fenced") {
        if (params.p_attempt_seq === 1) {
          return { data: { ok: false, reason: "session_revoked" }, error: null };
        }
        return { data: { ok: true, deviceId: "dev-1", registrationSeq: 2 }, error: null };
      }
      if (fn === "deactivate_native_push_device_fenced") {
        return {
          data: { ok: true, deactivated: true, reason: "deactivated_on_sign_out" },
          error: null,
        };
      }
      return { data: [], error: null };
    });

    await expect(
      registerNativePushDeviceServer(
        {
          userId: "11111111-1111-4111-8111-111111111111",
          sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          platform: "android",
          deviceId: "dev-1",
          fcmToken: "fcm_tok_rpc_valid_1234567890",
          attemptSeq: 1,
        },
        { rpcFn: rpcSpy },
      ),
    ).rejects.toThrow("session_revoked");

    const okReg = await registerNativePushDeviceServer(
      {
        userId: "11111111-1111-4111-8111-111111111111",
        sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        platform: "android",
        deviceId: "dev-1",
        fcmToken: "fcm_tok_rpc_valid_1234567890",
        attemptSeq: 2,
      },
      { rpcFn: rpcSpy },
    );
    expect(okReg).toEqual({
      ok: true,
      deviceId: "dev-1",
      sessionId: undefined,
      registrationSeq: 2,
    });

    const deact = await deactivateNativePushDeviceServer(
      {
        userId: "11111111-1111-4111-8111-111111111111",
        sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        deviceId: "dev-1",
        reason: "user_sign_out",
      },
      { rpcFn: rpcSpy },
    );
    expect(deact.deactivated).toBe(true);

    const listed = await listActiveNativePushDevicesForUsers(
      ["11111111-1111-4111-8111-111111111111"],
      {
        rpcFn: vi.fn(async () => ({ data: null, error: { message: "db error" } })),
      },
    );
    expect(listed).toEqual([]);
  });
});

describe("Migration 0031 — PGlite Atomic Session Fencing, Token Reassignment & Role Security", () => {
  let db: PGlite;
  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  const userC = "33333333-3333-4333-8333-333333333333";

  const sessA1 = "aaaaaaaa-1111-4111-8111-111111111111";
  const sessA2 = "aaaaaaaa-2222-4222-8222-222222222222";
  const sessB1 = "bbbbbbbb-1111-4111-8111-111111111111";
  const sessC1 = "cccccccc-1111-4111-8111-111111111111";
  const sessExpired = "eeeeeeee-1111-4111-8111-111111111111";

  beforeAll(async () => {
    db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE EXTENSION IF NOT EXISTS pgcrypto;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE TABLE auth.sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL,
        not_after timestamptz NULL
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        auto_scan_reminders boolean NOT NULL DEFAULT true,
        marketing_push_opt_in boolean NOT NULL DEFAULT false,
        unresolved_trades integer NOT NULL DEFAULT 0,
        marketing_opt_out boolean NOT NULL DEFAULT false,
        marketing_opt_out_at timestamptz NULL,
        marketing_email_opt_in_at timestamptz NULL,
        marketing_push_opt_in_at timestamptz NULL,
        marketing_email_unsubscribed boolean NOT NULL DEFAULT false,
        marketing_push_unsubscribed boolean NOT NULL DEFAULT false,
        marketing_unsubscribed_at timestamptz NULL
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
      INSERT INTO auth.users (id) VALUES ('${userA}'), ('${userB}'), ('${userC}');
      INSERT INTO public.profiles (id, auto_scan_reminders, marketing_push_opt_in, marketing_opt_out)
      VALUES
        ('${userA}', true, true, false),
        ('${userB}', true, false, false),
        ('${userC}', false, false, false);
    `);
    await db.exec(
      fs.readFileSync(path.resolve(process.cwd(), "drizzle/migrations/0029_package_c_foundation.sql"), "utf8"),
    );
    await db.exec(
      fs.readFileSync(path.resolve(process.cwd(), "drizzle/migrations/0030_native_push_delivery_telemetry.sql"), "utf8"),
    );
    await db.exec(
      fs.readFileSync(path.resolve(process.cwd(), "drizzle/migrations/0031_native_push_session_fencing.sql"), "utf8"),
    );
  }, 45_000);

  afterAll(async () => {
    await db.close();
  });

  async function callRegister(
    userId: string,
    sessionId: string,
    deviceId: string,
    token: string,
    seq: number,
  ) {
    const res = await db.query<{ r: { ok: boolean; reason?: string; registrationSeq?: number } }>(
      `SELECT public.register_native_push_device_fenced($1::uuid, $2::uuid, 'android', $3, $4, '1.1', $5::bigint) AS r`,
      [userId, sessionId, deviceId, token, seq],
    );
    return res.rows[0].r;
  }

  async function callDeactivate(
    userId: string,
    deviceId: string,
    sessionId: string,
    reason: string,
    seq: number | null = null,
  ) {
    const res = await db.query<{ r: { ok: boolean; deactivated: boolean; reason: string } }>(
      `SELECT public.deactivate_native_push_device_fenced($1::uuid, $2, $3::uuid, $4, $5::bigint) AS r`,
      [userId, deviceId, sessionId, reason, seq],
    );
    return res.rows[0].r;
  }

  it("enforces cancellation/sign-out before any device row exists without creating fake FCM rows", async () => {
    await db.exec(`DELETE FROM public.native_push_devices; DELETE FROM public.native_push_session_fences; DELETE FROM auth.sessions;`);
    await db.exec(`INSERT INTO auth.sessions (id, user_id, not_after) VALUES ('${sessA1}', '${userA}', now() + interval '1 hour');`);

    const timeoutFence = await callDeactivate(userA, "dev-0", sessA1, "client_timeout", 5);
    expect(timeoutFence).toMatchObject({ ok: true, deactivated: false, reason: "fenced_without_device_row" });

    const devCount = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.native_push_devices`);
    expect(devCount.rows[0].n).toBe(0);

    expect(await callRegister(userA, sessA1, "dev-0", "fcm_real_tok_000001", 5)).toEqual({
      ok: false,
      reason: "stale_registration_attempt",
    });

    expect(await callRegister(userA, sessA1, "dev-0", "fcm_real_tok_000001", 6)).toMatchObject({
      ok: true,
      registrationSeq: 6,
    });

    const delayed = await callDeactivate(userA, "dev-0", sessA1, "client_timeout", 5);
    expect(delayed).toMatchObject({ ok: true, deactivated: false, reason: "superseded_by_newer_registration" });

    const signout = await callDeactivate(userA, "dev-0", sessA1, "user_sign_out", null);
    expect(signout).toMatchObject({ ok: true, deactivated: true, reason: "deactivated_on_sign_out" });

    expect(await callRegister(userA, sessA1, "dev-0", "fcm_real_tok_000001", 99)).toEqual({
      ok: false,
      reason: "user_sign_out",
    });
  });

  it("blocks delayed registration/cleanup across A -> B -> C switches, preserves fresh login reactivation & preferences, and prunes revoked dispatches", async () => {
    await db.exec(`DELETE FROM public.native_push_devices; DELETE FROM public.native_push_session_fences; DELETE FROM auth.sessions;`);
    await db.exec(`
      INSERT INTO auth.sessions (id, user_id, not_after) VALUES
        ('${sessA1}', '${userA}', now() + interval '1 hour'),
        ('${sessB1}', '${userB}', now() + interval '1 hour'),
        ('${sessC1}', '${userC}', now() + interval '1 hour'),
        ('${sessA2}', '${userA}', now() + interval '1 hour'),
        ('${sessExpired}', '${userA}', now() - interval '1 minute');
    `);

    const sharedTok = "fcm_shared_device_tok_987654321";

    expect(await callRegister(userA, sessA1, "device-1", sharedTok, 10)).toMatchObject({ ok: true });
    expect(await callRegister(userB, sessB1, "device-1", sharedTok, 1)).toMatchObject({ ok: true });
    expect(await callRegister(userC, sessC1, "device-2", sharedTok, 1)).toMatchObject({ ok: true });

    expect(await callRegister(userA, sessA1, "device-1", sharedTok, 500)).toEqual({
      ok: false,
      reason: "token_reassigned",
    });
    expect(await callRegister(userB, sessB1, "device-1", sharedTok, 500)).toEqual({
      ok: false,
      reason: "token_reassigned",
    });

    const activeOwners = await db.query<{ user_id: string }>(
      `SELECT user_id::text FROM public.native_push_devices WHERE fcm_token = $1 AND is_active = true`,
      [sharedTok],
    );
    expect(activeOwners.rows.map((r) => r.user_id)).toEqual([userC]);

    expect(await callRegister(userA, sessA2, "device-1", sharedTok, 1)).toMatchObject({ ok: true });
    const aRow = await db.query<{ is_active: boolean; notifications_enabled: boolean; marketing_push_enabled: boolean; active_session_id: string }>(
      `SELECT is_active, notifications_enabled, marketing_push_enabled, active_session_id::text
       FROM public.native_push_devices WHERE user_id = $1 AND device_id = 'device-1'`,
      [userA],
    );
    expect(aRow.rows[0]).toEqual({
      is_active: true,
      notifications_enabled: true,
      marketing_push_enabled: true,
      active_session_id: sessA2,
    });

    const staleCleanup = await callDeactivate(userA, "device-1", sessA1, "user_sign_out", null);
    expect(staleCleanup).toMatchObject({ ok: true, deactivated: false, reason: "stale_session_ignored" });

    const validDispatch = await db.query<{ id: string }>(
      `SELECT id::text FROM public.list_active_native_push_devices_for_users_fenced(ARRAY['${userA}'::uuid, '${userB}'::uuid, '${userC}'::uuid])`,
    );
    expect(validDispatch.rows).toHaveLength(1);

    expect(await callRegister(userA, sessExpired, "device-x", "fcm_expired_tok_12345", 1)).toEqual({
      ok: false,
      reason: "session_revoked",
    });

    await db.exec(`DELETE FROM auth.sessions WHERE id = '${sessA2}'`);
    const postRevokeDispatch = await db.query<{ id: string }>(
      `SELECT id::text FROM public.list_active_native_push_devices_for_users_fenced(ARRAY['${userA}'::uuid])`,
    );
    expect(postRevokeDispatch.rows).toHaveLength(0);

    const prunedRow = await db.query<{ is_active: boolean; invalidated_reason: string }>(
      `SELECT is_active, invalidated_reason FROM public.native_push_devices WHERE user_id = $1 AND device_id = 'device-1'`,
      [userA],
    );
    expect(prunedRow.rows[0]).toEqual({
      is_active: false,
      invalidated_reason: "session_revoked_or_expired",
    });
  });

  it("blocks anon and authenticated roles from fences table and SECURITY DEFINER RPCs", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(
        db.exec(`SET LOCAL ROLE ${role}; SELECT count(*) FROM public.native_push_session_fences;`),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        db.exec(
          `SET LOCAL ROLE ${role}; SELECT public.register_native_push_device_fenced('${userA}'::uuid, '${sessA1}'::uuid, 'android', 'd1', 'fcm_tok_1234567890', '1.1', 1);`,
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        db.exec(
          `SET LOCAL ROLE ${role}; SELECT public.deactivate_native_push_device_fenced('${userA}'::uuid, 'd1', '${sessA1}'::uuid, 'user_sign_out', 1);`,
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        db.exec(
          `SET LOCAL ROLE ${role}; SELECT * FROM public.list_active_native_push_devices_for_users_fenced(ARRAY['${userA}'::uuid]);`,
        ),
      ).rejects.toThrow(/permission denied/i);
    }
  });

  it("isolates fences per (session_id, device_id) so one device timeout/reassignment never invalidates another legitimate device, and verifies hardened search_path", async () => {
    await db.exec(`DELETE FROM public.native_push_devices; DELETE FROM public.native_push_session_fences; DELETE FROM auth.sessions;`);
    await db.exec(`
      INSERT INTO auth.sessions (id, user_id, not_after) VALUES
        ('${sessA1}', '${userA}', now() + interval '1 hour'),
        ('${sessB1}', '${userB}', now() + interval '1 hour');
    `);

    // Customer A registers legitimate Tablet dev-tablet and Phone dev-phone under sessA1
    expect(await callRegister(userA, sessA1, "dev-tablet", "fcm_tablet_tok_123456", 1)).toMatchObject({ ok: true });
    expect(await callRegister(userA, sessA1, "dev-phone", "fcm_phone_tok_123456", 1)).toMatchObject({ ok: true });

    // dev-phone times out at higher seq 99 and also gets reassigned to userB
    expect(await callDeactivate(userA, "dev-phone", sessA1, "client_timeout", 99)).toMatchObject({ ok: true, deactivated: true });
    expect(await callRegister(userB, sessB1, "dev-phone", "fcm_phone_tok_123456", 1)).toMatchObject({ ok: true });

    // Customer A's unrelated dev-tablet stays active and can still legitimately refresh under sessA1 at seq 2
    expect(await callRegister(userA, sessA1, "dev-tablet", "fcm_tablet_tok_234567", 2)).toMatchObject({ ok: true });
    const activeA = await db.query<{ device_id: string }>(
      `SELECT device_id FROM public.list_active_native_push_devices_for_users_fenced(ARRAY['${userA}'::uuid])`,
    );
    expect(activeA.rows.map((r) => r.device_id)).toEqual(["dev-tablet"]);

    // Verify all 3 SECURITY DEFINER functions enforce search_path='' and prosecdef=true
    const fnAudit = await db.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(
      `SELECT p.proname, p.prosecdef, p.proconfig
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           'register_native_push_device_fenced',
           'deactivate_native_push_device_fenced',
           'list_active_native_push_devices_for_users_fenced'
         )
       ORDER BY p.proname`,
    );
    expect(fnAudit.rows).toHaveLength(3);
    for (const row of fnAudit.rows) {
      expect(row.prosecdef).toBe(true);
      expect(row.proconfig).toContain('search_path=""');
    }
  });
});
