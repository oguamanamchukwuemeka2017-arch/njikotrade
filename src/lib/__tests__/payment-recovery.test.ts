import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SUBSCRIPTION_PLANS } from "../payments/packs";
import { KorapayApiError, korapayProvider } from "../payments/adapters/korapay.server";
import {
  findOrReconcileActiveIntent,
  processPaymentWebhook,
  recordPendingIntent,
  reconcileDuePendingPayments,
  reconcileReference,
  reconcileUserPayments,
  type CreateIntentInput,
  type PaymentIntentRecord,
  type PaymentIntentStore,
  type RecoveryDeps,
} from "../payments/recovery.server";
import type { CreditOutcome } from "../payments/credit.server";
import type { PaymentProvider, TransactionStatus } from "../payments/types";
import { describePaymentIntent } from "../pending-payment";

function createInMemoryStore(): PaymentIntentStore & { rows: Map<string, PaymentIntentRecord> } {
  const rows = new Map<string, PaymentIntentRecord>();
  let seq = 1;
  return {
    rows,
    async isAvailable() {
      return true;
    },
    async getByReference(reference) {
      return rows.get(reference) ?? null;
    },
    async listUserPending(userId, limit = 10) {
      return [...rows.values()]
        .filter((r) => r.user_id === userId && (r.status === "pending" || r.status === "confirming"))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
    },
    async listUserRecent(userId, limit = 8) {
      return [...rows.values()]
        .filter((r) => r.user_id === userId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
    },
    async listDuePending(nowIso, limit = 25) {
      const nowMs = Date.parse(nowIso);
      return [...rows.values()]
        .filter(
          (r) =>
            (r.status === "pending" || r.status === "confirming") &&
            (!r.next_retry_at || Date.parse(r.next_retry_at) <= nowMs),
        )
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(0, limit);
    },
    async insertPending(input: CreateIntentInput, nowIso: string) {
      const existing = rows.get(input.reference);
      if (existing) return existing;
      const rec: PaymentIntentRecord = {
        id: `intent-${seq++}`,
        reference: input.reference,
        user_id: input.user_id,
        provider: input.provider,
        kind: input.kind,
        plan_id: input.plan_id ?? null,
        credits: input.credits ?? null,
        amount: input.amount,
        currency: input.currency,
        checkout_url: input.checkout_url ?? null,
        status: "pending",
        provider_status: null,
        attempt_count: 0,
        last_checked_at: null,
        next_retry_at: nowIso,
        last_error: null,
        confirmed_at: null,
        expires_at: input.expires_at ?? new Date(Date.parse(nowIso) + 24 * 60 * 60 * 1000).toISOString(),
        created_at: nowIso,
        updated_at: nowIso,
      };
      rows.set(input.reference, rec);
      return rec;
    },
    async updateByReference(reference, patch) {
      const existing = rows.get(reference);
      if (!existing) return null;
      const updated = { ...existing, ...patch };
      rows.set(reference, updated);
      return updated;
    },
  };
}

describe("Korapay payment recovery & PGlite subscription idempotency", () => {
  const userId = "00000000-0000-4000-8000-000000000099";
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${userId}'::uuid $$;
      INSERT INTO auth.users (id) VALUES ('${userId}');
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        credits integer DEFAULT 50,
        subscription_plan text,
        subscription_daily_credits integer DEFAULT 0,
        subscription_credits integer DEFAULT 0,
        subscription_next_refill_at timestamptz,
        subscription_expires_at timestamptz
      );
      CREATE TABLE public.credit_transactions (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
        user_id uuid NOT NULL,
        type text NOT NULL,
        amount integer NOT NULL,
        description text,
        reference text,
        credit_source_type text,
        created_at timestamptz DEFAULT now()
      );
      CREATE UNIQUE INDEX tx_subscription_reference_unique
        ON public.credit_transactions (reference)
        WHERE (reference IS NOT NULL AND type = 'subscription');
      INSERT INTO public.profiles (id) VALUES ('${userId}');
    `);
    await db.exec(
      readFileSync(new URL("../../../drizzle/migrations/0007_daily_subscription_refills.sql", import.meta.url), "utf8"),
    );
    // Test schema DDL from 0013 (without Supabase-only `authenticated` role requirement if absent in PGlite).
    await db.exec(`
      DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await db.exec(readFileSync(new URL("../../../drizzle/migrations/0013_payment_intents.sql", import.meta.url), "utf8"));
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec(`
      DELETE FROM public.credit_transactions;
      UPDATE public.profiles
      SET credits = 50,
          subscription_plan = NULL,
          subscription_daily_credits = 0,
          subscription_credits = 0,
          subscription_next_refill_at = NULL,
          subscription_expires_at = NULL
      WHERE id = '${userId}';
    `);
  });

  async function creditWithRealSql(tx: TransactionStatus, opts?: { expectUserId?: string }): Promise<CreditOutcome> {
    if (tx.status !== "success") return { credited: false, reason: tx.rawStatus };
    const uid = tx.metadata.user_id ?? "";
    if (opts?.expectUserId && opts.expectUserId !== uid) throw new Error("Reference does not belong to this account");
    const plan = SUBSCRIPTION_PLANS[tx.metadata.plan as keyof typeof SUBSCRIPTION_PLANS];
    if (!plan) return { credited: false, reason: "invalid_plan" };
    if (tx.currency && tx.currency.toUpperCase() !== "NGN") return { credited: false, reason: "currency_mismatch" };
    if (tx.amount !== null && Math.round(tx.amount * 100) < Math.round(plan.naira * 100)) {
      return { credited: false, reason: "amount_mismatch" };
    }
    try {
      await db.query("SELECT public.activate_subscription($1,$2,$3,$4,$5,$6)", [
        uid,
        plan.name,
        plan.dailyCredits,
        plan.days,
        tx.reference,
        plan.naira,
      ]);
    } catch (e: any) {
      if (!/duplicate key|unique/i.test(String(e?.message ?? ""))) throw e;
    }
    return { credited: true, credits: 0, naira: plan.naira, plan: plan.name };
  }

  function makeHarness(opts: {
    nowMs?: number;
    secret?: string;
    onGetStatus: (reference: string) => Promise<TransactionStatus>;
  }) {
    let now = opts.nowMs ?? Date.parse("2026-12-10T10:00:00Z");
    const secret = opts.secret ?? "sk_live_test_secret_key_for_hmac";
    const store = createInMemoryStore();
    const notifications: Array<{ ref: string; plan?: string }> = [];
    const statusCalls: string[] = [];

    const provider: PaymentProvider = {
      id: "korapay",
      label: "Korapay",
      isConfigured: () => true,
      async createCharge() {
        throw new Error("not used");
      },
      async getTransactionStatus(reference) {
        statusCalls.push(reference);
        return opts.onGetStatus(reference);
      },
      async verifyWebhook({ rawBody, headers }) {
        const parsed = JSON.parse(rawBody);
        const sig = headers.get("x-korapay-signature") ?? "";
        const expected = createHmac("sha256", secret).update(JSON.stringify(parsed.data ?? {})).digest("hex");
        if (sig !== expected) return { valid: false, reason: "invalid_signature" };
        const isSuccess = parsed.event === "charge.success";
        return {
          valid: true,
          type: isSuccess ? "charge.success" : "other",
          transaction: isSuccess
            ? {
                status: "success",
                rawStatus: "success",
                reference: parsed.data.reference,
                amount: parsed.data.amount,
                currency: parsed.data.currency,
                metadata: parsed.data.metadata ?? {},
              }
            : null,
        };
      },
    };

    const deps: RecoveryDeps = {
      store,
      getProvider: (id) => (id === "korapay" ? provider : undefined),
      creditTransaction: creditWithRealSql,
      notifyConfirmed: async (intent, outcome) => {
        notifications.push({ ref: intent.reference, plan: outcome.credited ? outcome.plan : undefined });
      },
      now: () => now,
    };

    return {
      deps,
      store,
      secret,
      statusCalls,
      notifications,
      advanceMs: (ms: number) => {
        now += ms;
      },
      signWebhook: (event: string, data: Record<string, unknown>) => {
        const rawBody = JSON.stringify({ event, data });
        const sig = createHmac("sha256", secret).update(JSON.stringify(data)).digest("hex");
        return { rawBody, headers: new Headers({ "x-korapay-signature": sig }) };
      },
    };
  }

  it("recovers when customer closes browser after transferring (cron sweep activates & notifies once)", async () => {
    const plan = SUBSCRIPTION_PLANS.monthly;
    let settled = false;
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: settled ? "success" : "pending",
        rawStatus: settled ? "success" : "processing",
        reference,
        amount: settled ? plan.naira : null,
        currency: "NGN",
        metadata: {},
      }),
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_closed_tab_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
      checkout_url: "https://checkout.korapay.com/1",
    });

    // Customer closes browser while transfer is still processing.
    const sweep1 = await reconcileDuePendingPayments(h.deps);
    expect(sweep1).toEqual({ checked: 1, confirmed: 0, transientErrors: 0 });
    expect((await h.store.getByReference("ntsub_closed_tab_1"))?.status).toBe("confirming");

    // Bank clears 2 minutes later with browser still closed.
    settled = true;
    h.advanceMs(2 * 60 * 1000);
    const sweep2 = await reconcileDuePendingPayments(h.deps);
    expect(sweep2).toEqual({ checked: 1, confirmed: 1, transientErrors: 0 });
    expect(h.notifications).toEqual([{ ref: "ntsub_closed_tab_1", plan: "Monthly Pro" }]);

    const prof = await db.query<{ subscription_plan: string; subscription_credits: number }>(
      "SELECT subscription_plan, subscription_credits FROM public.profiles WHERE id = $1",
      [userId],
    );
    expect(prof.rows[0]).toEqual({ subscription_plan: "Monthly Pro", subscription_credits: SUBSCRIPTION_PLANS.monthly.dailyCredits });
  });

  it("recovers automatically when customer returns hours later with empty localStorage", async () => {
    const plan = SUBSCRIPTION_PLANS.weekly;
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: "success",
        rawStatus: "success",
        reference,
        amount: plan.naira,
        currency: "NGN",
        // Even if Korapay omits metadata, server-persisted intent supplies user_id + plan.
        metadata: {},
      }),
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_hours_later_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "weekly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    // Simulate returning 6 hours later on a new device (explicitRef: null / empty localStorage).
    h.advanceMs(6 * 60 * 60 * 1000);
    const rec = await reconcileUserPayments(h.deps, { userId, explicitRef: null, bypassCooldown: false });

    expect(rec.confirmedNow).toHaveLength(1);
    expect(rec.activeIntents).toHaveLength(0);
    expect(rec.recentIntents[0]?.status).toBe("confirmed");

    const prof = await db.query<{ subscription_plan: string; subscription_credits: number }>(
      "SELECT subscription_plan, subscription_credits FROM public.profiles WHERE id = $1",
      [userId],
    );
    expect(prof.rows[0]).toEqual({ subscription_plan: "Weekly Pro", subscription_credits: 1500 });
  });

  it("verifies and activates when a webhook arrives late (and rejects tampered signatures)", async () => {
    const plan = SUBSCRIPTION_PLANS.yearly;
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: "success",
        rawStatus: "success",
        reference,
        amount: plan.naira,
        currency: "NGN",
        metadata: { user_id: userId, plan: "yearly" },
      }),
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_late_webhook_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "yearly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    // Reject spoofed/tampered callback first.
    const bad = await processPaymentWebhook(h.deps, {
      providerId: "korapay",
      rawBody: JSON.stringify({ event: "charge.success", data: { reference: "ntsub_late_webhook_1", amount: plan.naira } }),
      headers: new Headers({ "x-korapay-signature": "0000bad" }),
    });
    expect(bad.statusCode).toBe(401);

    // Late webhook arrives 5 hours later.
    h.advanceMs(5 * 60 * 60 * 1000);
    const signed = h.signWebhook("charge.success", {
      reference: "ntsub_late_webhook_1",
      status: "success",
      amount: plan.naira,
      currency: "NGN",
      metadata: { user_id: userId, plan: "yearly" },
    });
    const ok = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    expect(ok).toEqual({ statusCode: 200, body: "ok" });
    expect(h.statusCalls).toEqual(["ntsub_late_webhook_1"]); // Verified directly with Korapay API!
    expect((await h.store.getByReference("ntsub_late_webhook_1"))?.status).toBe("confirmed");
  });

  it("handles temporary Korapay API failures safely without failing the payment or losing state", async () => {
    const plan = SUBSCRIPTION_PLANS.monthly;
    let outage = true;
    const h = makeHarness({
      onGetStatus: async (reference) => {
        if (outage) throw new KorapayApiError("Korapay gateway 503", { status: 503, transient: true });
        return {
          status: "success",
          rawStatus: "success",
          reference,
          amount: plan.naira,
          currency: "NGN",
          metadata: { user_id: userId, plan: "monthly" },
        };
      },
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_temp_outage_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    // Webhook arrives during Korapay verification API outage -> returns 503 so Korapay retries!
    const signed = h.signWebhook("charge.success", {
      reference: "ntsub_temp_outage_1",
      status: "success",
      amount: plan.naira,
      currency: "NGN",
      metadata: { user_id: userId, plan: "monthly" },
    });
    const whOutage = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    expect(whOutage.statusCode).toBe(503);

    const midState = await h.store.getByReference("ntsub_temp_outage_1");
    expect(midState?.status).toBe("confirming");
    expect(midState?.last_error).toContain("503");

    // Customer opens Wallet while API is still down: stays pending/confirming, never tells them it failed.
    const walletDuringOutage = await reconcileUserPayments(h.deps, { userId, bypassCooldown: true });
    expect(walletDuringOutage.transientError).toBe(true);
    expect(walletDuringOutage.activeIntents).toHaveLength(1);
    expect(describePaymentIntent(walletDuringOutage.activeIntents[0]!).tone).toBe("pending");

    // Outage clears -> next check confirms & activates once.
    outage = false;
    h.advanceMs(10 * 60 * 1000);
    const recovered = await reconcileUserPayments(h.deps, { userId, bypassCooldown: false });
    expect(recovered.confirmedNow).toHaveLength(1);
    expect(recovered.activeIntents).toHaveLength(0);
  });

  it("prevents duplicate subscription activation and duplicate credits on duplicate webhooks", async () => {
    const plan = SUBSCRIPTION_PLANS.monthly;
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: "success",
        rawStatus: "success",
        reference,
        amount: plan.naira,
        currency: "NGN",
        metadata: { user_id: userId, plan: "monthly" },
      }),
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_dup_webhook_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    const signed = h.signWebhook("charge.success", {
      reference: "ntsub_dup_webhook_1",
      status: "success",
      amount: plan.naira,
      currency: "NGN",
      metadata: { user_id: userId, plan: "monthly" },
    });

    const first = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    const second = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    const thirdReturnVerify = await reconcileReference(h.deps, {
      reference: "ntsub_dup_webhook_1",
      userId,
      source: "verify",
      bypassCooldown: true,
    });

    expect(first).toEqual({ statusCode: 200, body: "ok" });
    expect(second).toEqual({ statusCode: 200, body: "ok" });
    expect(thirdReturnVerify.alreadyConfirmed).toBe(true);

    const txCount = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.credit_transactions WHERE reference = 'ntsub_dup_webhook_1'",
    );
    expect(txCount.rows[0]?.count).toBe(1);

    // Expiry must be ~30 days from now, NOT 90 days.
    const exp = await db.query<{ days_left: number }>(
      "SELECT EXTRACT(EPOCH FROM (subscription_expires_at - now())) / 86400 AS days_left FROM public.profiles WHERE id = $1",
      [userId],
    );
    expect(Number(exp.rows[0]?.days_left)).toBeGreaterThan(29);
    expect(Number(exp.rows[0]?.days_left)).toBeLessThan(31);
  });

  it("handles repeated Wallet refreshes safely with backoff and blocks duplicate payment prompts", async () => {
    const plan = SUBSCRIPTION_PLANS.monthly;
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: "pending",
        rawStatus: "processing",
        reference,
        amount: plan.naira,
        currency: "NGN",
        metadata: {},
      }),
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_refresh_spam_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    // Refresh #1 hits Korapay once and schedules exponential backoff.
    await reconcileUserPayments(h.deps, { userId, bypassCooldown: false });
    // Refreshes #2-#6 within 5 seconds are throttled safely.
    for (let i = 0; i < 5; i++) {
      h.advanceMs(1000);
      await reconcileUserPayments(h.deps, { userId, bypassCooldown: false });
    }
    expect(h.statusCalls).toHaveLength(1);

    // Attempting another checkout while still pending returns blockingIntent so user isn't charged again.
    const guard = await findOrReconcileActiveIntent(h.deps, { userId, provider: "korapay" });
    expect(guard.blockingIntent?.reference).toBe("ntsub_refresh_spam_1");

    // Manual "Check status" (`bypassCooldown: true`) forces a fresh check immediately.
    await reconcileUserPayments(h.deps, { userId, bypassCooldown: true });
    expect(h.statusCalls).toHaveLength(3); // 1 initial + 1 guard + 1 manual bypass

    // After 24h with no confirmation, intent transitions cleanly to `expired`.
    h.advanceMs(25 * 60 * 60 * 1000);
    const expiredRes = await reconcileUserPayments(h.deps, { userId, bypassCooldown: true });
    expect(expiredRes.activeIntents).toHaveLength(0);
    expect(expiredRes.recentIntents[0]?.status).toBe("expired");
    expect(describePaymentIntent(expiredRes.recentIntents[0]!).tone).toBe("expired");
  });

  it("korapayProvider retries transient 503 responses, handles 404 as pending, and verifies raw-JSON HMAC slices", async () => {
    process.env.KORAPAY_SECRET_KEY = "sk_live_unit_test_secret";
    let attempts = 0;
    const fetchMock = vi.fn(async (url: string) => {
      attempts += 1;
      if (url.includes("retry_ref") && attempts < 3) {
        return new Response(JSON.stringify({ status: false, message: "Upstream busy" }), { status: 503 });
      }
      if (url.includes("missing_ref")) {
        return new Response(JSON.stringify({ status: false, message: "Not found" }), { status: 404 });
      }
      return new Response(
        JSON.stringify({
          status: true,
          data: { reference: "retry_ref", status: "success", amount: SUBSCRIPTION_PLANS.monthly.naira, currency: "NGN", metadata: { plan: "monthly" } },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const recovered = await korapayProvider.getTransactionStatus("retry_ref");
      expect(attempts).toBe(3);
      expect(recovered.status).toBe("success");
      expect(recovered.currency).toBe("NGN");

      const notYet = await korapayProvider.getTransactionStatus("missing_ref");
      expect(notYet.status).toBe("pending");
      expect(notYet.rawStatus).toBe("not_found");

      // Raw JSON slice with `.00` formatted number signed directly by Korapay still validates HMAC strictly.
      const rawBody = '{"event":"charge.success","data":{"reference":"raw_1","amount":9950.00,"status":"success"}}';
      const rawDataSlice = '{"reference":"raw_1","amount":9950.00,"status":"success"}';
      const sig = createHmac("sha256", process.env.KORAPAY_SECRET_KEY).update(rawDataSlice).digest("hex");
      const wh = await korapayProvider.verifyWebhook({
        rawBody,
        headers: new Headers({ "x-korapay-signature": sig }),
      });
      expect(wh.valid).toBe(true);
      if (wh.valid) expect(wh.type).toBe("charge.success");
    } finally {
      vi.unstubAllGlobals();
      delete process.env.KORAPAY_SECRET_KEY;
    }
  });

  it("allows a valid HMAC-verified charge.success webhook to confirm a locally expired intent while excluding expired intents from cron polling", async () => {
    const plan = SUBSCRIPTION_PLANS.monthly;
    let settled = false;
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: settled ? "success" : "pending",
        rawStatus: settled ? "success" : "processing",
        reference,
        amount: settled ? plan.naira : null,
        currency: "NGN",
        metadata: {},
      }),
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_expired_late_webhook_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    // Advance past 24h TTL so background cron transitions the unpaid intent to expired.
    h.advanceMs(25 * 60 * 60 * 1000);
    await reconcileDuePendingPayments(h.deps);
    expect((await h.store.getByReference("ntsub_expired_late_webhook_1"))?.status).toBe("expired");

    // Subsequent ordinary cron polling excludes expired intents (0 new Korapay API calls).
    const callsBeforeCron = h.statusCalls.length;
    const cronAfterExpiry = await reconcileDuePendingPayments(h.deps);
    expect(cronAfterExpiry).toEqual({ checked: 0, confirmed: 0, transientErrors: 0 });
    expect(h.statusCalls.length).toBe(callsBeforeCron);

    // Late genuine bank settlement triggers an HMAC-verified charge.success webhook -> must still verify & credit!
    settled = true;
    const signed = h.signWebhook("charge.success", {
      reference: "ntsub_expired_late_webhook_1",
      status: "success",
      amount: plan.naira,
      currency: "NGN",
      metadata: { user_id: userId, plan: "monthly" },
    });
    const wh = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    expect(wh).toEqual({ statusCode: 200, body: "ok" });
    expect((await h.store.getByReference("ntsub_expired_late_webhook_1"))?.status).toBe("confirmed");

    const prof = await db.query<{ subscription_plan: string; subscription_credits: number }>(
      "SELECT subscription_plan, subscription_credits FROM public.profiles WHERE id = $1",
      [userId],
    );
    expect(prof.rows[0]).toEqual({ subscription_plan: "Monthly Pro", subscription_credits: SUBSCRIPTION_PLANS.monthly.dailyCredits });
  });

  it("verifies Korapay ownership before inserting a legacy reference so a mismatched caller cannot poison it", async () => {
    const plan = SUBSCRIPTION_PLANS.weekly;
    const attackerId = "00000000-0000-4000-8000-0000000000aa";
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: "success",
        rawStatus: "success",
        reference,
        amount: plan.naira,
        currency: "NGN",
        metadata: { user_id: userId, plan: "weekly" },
      }),
    });

    // Attacker tries to claim an unrecorded legacy reference via /wallet?ref=...
    await expect(
      reconcileReference(h.deps, {
        reference: "ntsub_legacy_ref_999",
        userId: attackerId,
        source: "verify",
        bypassCooldown: true,
      }),
    ).rejects.toThrow("Reference does not belong to this account");

    // Critically: attacker's failed check must NOT insert or poison `payment_intents`.
    expect(await h.store.getByReference("ntsub_legacy_ref_999")).toBeNull();

    // Real owner verifies cleanly and activates subscription.
    const ownerRes = await reconcileReference(h.deps, {
      reference: "ntsub_legacy_ref_999",
      userId,
      source: "verify",
      bypassCooldown: true,
    });
    expect(ownerRes.status).toBe("confirmed");
    expect(ownerRes.credited).toBe(true);
    const saved = await h.store.getByReference("ntsub_legacy_ref_999");
    expect(saved?.user_id).toBe(userId);
    expect(saved?.status).toBe("confirmed");
  });

  it("keeps a pending subscription from blocking an independent wallet credit top-up while still blocking duplicate subscriptions", async () => {
    const plan = SUBSCRIPTION_PLANS.monthly;
    const h = makeHarness({
      onGetStatus: async (reference) => ({
        status: "pending",
        rawStatus: "processing",
        reference,
        amount: plan.naira,
        currency: "NGN",
        metadata: {},
      }),
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_only_blocks_sub_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    // Independent wallet top-up is NOT blocked by a pending subscription.
    const topupCheck = await findOrReconcileActiveIntent(h.deps, {
      userId,
      provider: "korapay",
      kind: "topup",
    });
    expect(topupCheck).toEqual({ blockingIntent: null, confirmedNow: null });

    // A second subscription checkout IS still blocked while the existing subscription transfer verifies.
    const subCheck = await findOrReconcileActiveIntent(h.deps, {
      userId,
      provider: "korapay",
      kind: "subscription",
    });
    expect(subCheck.blockingIntent?.reference).toBe("ntsub_only_blocks_sub_1");
  });

  it("korapayProvider rejects nested or string-literal \"data\":{ spoofing while verifying genuine top-level .00 slices", async () => {
    process.env.KORAPAY_SECRET_KEY = "sk_live_unit_test_secret";
    try {
      const spoofedSlice = '{"reference":"ntsub_evil","status":"failed"}';
      const spoofedSig = createHmac("sha256", process.env.KORAPAY_SECRET_KEY).update(spoofedSlice).digest("hex");

      // Nested `"data":{` inside `"meta"` before top-level `"data"` cannot forge HMAC or charge.failed.
      const nestedBody =
        '{"event":"charge.failed","meta":{"data":{"reference":"ntsub_evil","status":"failed"}},"data":{"reference":"ntsub_real","amount":9950,"status":"success"}}';
      const nestedRes = await korapayProvider.verifyWebhook({
        rawBody: nestedBody,
        headers: new Headers({ "x-korapay-signature": spoofedSig }),
      });
      expect(nestedRes).toEqual({ valid: false, reason: "invalid_signature" });

      // Escaped `"\"data\":{...}"` inside a string literal before top-level `"data"` cannot pass HMAC.
      const stringLiteralBody =
        '{"event":"charge.failed","note":"\\"data\\":{\\"reference\\":\\"ntsub_evil\\",\\"status\\":\\"failed\\"}","data":{"reference":"ntsub_real","amount":9950,"status":"success"}}';
      const stringRes = await korapayProvider.verifyWebhook({
        rawBody: stringLiteralBody,
        headers: new Headers({ "x-korapay-signature": spoofedSig }),
      });
      expect(stringRes).toEqual({ valid: false, reason: "invalid_signature" });

      // Duplicate top-level `"data"` keys cannot verify against the shadowed first `"data"` slice.
      const dupFirstSlice = '{"reference":"dup_1","amount":9950.00,"status":"success"}';
      const dupFirstSig = createHmac("sha256", process.env.KORAPAY_SECRET_KEY).update(dupFirstSlice).digest("hex");
      const dupBody =
        '{"event":"charge.success","data":{"reference":"dup_1","amount":9950.00,"status":"success"},"data":{"reference":"dup_2","amount":1.00,"status":"success"}}';
      const dupRes = await korapayProvider.verifyWebhook({
        rawBody: dupBody,
        headers: new Headers({ "x-korapay-signature": dupFirstSig }),
      });
      expect(dupRes).toEqual({ valid: false, reason: "invalid_signature" });

      // Genuine top-level `.00` raw slice still verifies even when preceded by nested/string `"data":{` text.
      const realSlice = '{"reference":"raw_2","amount":9950.00,"status":"success"}';
      const realSig = createHmac("sha256", process.env.KORAPAY_SECRET_KEY).update(realSlice).digest("hex");
      const realBody =
        `{"event":"charge.success","note":"\\"data\\":{\\"bad\\":1}","meta":{"data":{"bad":2}},"data":${realSlice}}`;
      const realRes = await korapayProvider.verifyWebhook({
        rawBody: realBody,
        headers: new Headers({ "x-korapay-signature": realSig }),
      });
      expect(realRes.valid).toBe(true);
      if (realRes.valid) {
        expect(realRes.type).toBe("charge.success");
        expect(realRes.transaction?.reference).toBe("raw_2");
      }
    } finally {
      delete process.env.KORAPAY_SECRET_KEY;
    }
  });

  it("returns 503 for an expired intent on charge.success while Korapay reports processing/not_found, preserves expired out of cron, then confirms on success", async () => {
    const plan = SUBSCRIPTION_PLANS.monthly;
    let mode: "processing" | "not_found" | "success" | "korapay_expired" = "processing";
    const h = makeHarness({
      onGetStatus: async (reference) => {
        if (mode === "processing") {
          return { status: "pending", rawStatus: "processing", reference, amount: null, currency: "NGN", metadata: {} };
        }
        if (mode === "not_found") {
          return { status: "pending", rawStatus: "not_found", reference, amount: null, metadata: {} };
        }
        if (mode === "korapay_expired") {
          return { status: "failed", rawStatus: "expired", reference, amount: null, currency: "NGN", metadata: {} };
        }
        return { status: "success", rawStatus: "success", reference, amount: plan.naira, currency: "NGN", metadata: {} };
      },
    });

    await recordPendingIntent(h.deps, {
      reference: "ntsub_expired_retry_503_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });

    // Expire locally after 25h.
    h.advanceMs(25 * 60 * 60 * 1000);
    await reconcileDuePendingPayments(h.deps);
    expect((await h.store.getByReference("ntsub_expired_retry_503_1"))?.status).toBe("expired");

    const signed = h.signWebhook("charge.success", {
      reference: "ntsub_expired_retry_503_1",
      status: "success",
      amount: plan.naira,
      currency: "NGN",
      metadata: { user_id: userId, plan: "monthly" },
    });

    // 1. Korapay API still reports "processing" -> 503 retry, status remains "expired" & next_retry_at remains null.
    const whProcessing = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    expect(whProcessing).toEqual({ statusCode: 503, body: "Verification pending — retry" });
    const afterProcessing = await h.store.getByReference("ntsub_expired_retry_503_1");
    expect(afterProcessing?.status).toBe("expired");
    expect(afterProcessing?.next_retry_at).toBeNull();

    // 2. Korapay API returns 404 "not_found" -> 503 retry, still excluded from cron polling.
    mode = "not_found";
    const whNotFound = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    expect(whNotFound).toEqual({ statusCode: 503, body: "Verification pending — retry" });
    const afterNotFound = await h.store.getByReference("ntsub_expired_retry_503_1");
    expect(afterNotFound?.status).toBe("expired");
    expect(afterNotFound?.next_retry_at).toBeNull();
    expect(await reconcileDuePendingPayments(h.deps)).toEqual({ checked: 0, confirmed: 0, transientErrors: 0 });

    // 3. Korapay API flips to "success" -> 200 ok, confirms intent & activates subscription once.
    mode = "success";
    const whSuccess = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signed });
    expect(whSuccess).toEqual({ statusCode: 200, body: "ok" });
    const afterSuccess = await h.store.getByReference("ntsub_expired_retry_503_1");
    expect(afterSuccess?.status).toBe("confirmed");
    expect(afterSuccess?.next_retry_at).toBeNull();

    const prof = await db.query<{ subscription_plan: string; subscription_credits: number }>(
      "SELECT subscription_plan, subscription_credits FROM public.profiles WHERE id = $1",
      [userId],
    );
    expect(prof.rows[0]).toEqual({ subscription_plan: "Monthly Pro", subscription_credits: SUBSCRIPTION_PLANS.monthly.dailyCredits });

    // 4. Separate expired intent where Korapay API itself reports terminal "expired" -> returns 400 (no endless retries).
    mode = "processing";
    await recordPendingIntent(h.deps, {
      reference: "ntsub_expired_terminal_400_1",
      user_id: userId,
      provider: "korapay",
      kind: "subscription",
      plan_id: "monthly",
      credits: 0,
      amount: plan.naira,
      currency: "NGN",
    });
    h.advanceMs(25 * 60 * 60 * 1000);
    await reconcileDuePendingPayments(h.deps);
    mode = "korapay_expired";
    const signedTerminal = h.signWebhook("charge.success", {
      reference: "ntsub_expired_terminal_400_1",
      status: "success",
      amount: plan.naira,
      currency: "NGN",
      metadata: { user_id: userId, plan: "monthly" },
    });
    const whTerminal = await processPaymentWebhook(h.deps, { providerId: "korapay", ...signedTerminal });
    expect(whTerminal).toEqual({ statusCode: 400, body: "expired" });
  });

  it("updates matching payment_intents row to confirmed on non-Korapay charge.success webhooks while guarding user_id and missing table", async () => {
    const store = createInMemoryStore();
    const now = Date.parse("2026-12-10T12:00:00Z");
    const paystackProviderMock: PaymentProvider = {
      id: "paystack",
      label: "Paystack",
      isConfigured: () => true,
      async createCharge() {
        throw new Error("not used");
      },
      async getTransactionStatus() {
        throw new Error("not used");
      },
      async verifyWebhook({ rawBody }) {
        const payload = JSON.parse(rawBody);
        return {
          valid: true,
          type: "charge.success",
          transaction: {
            status: "success",
            rawStatus: "success",
            reference: payload.reference,
            amount: payload.amount,
            currency: payload.currency,
            metadata: payload.metadata,
          },
        };
      },
    };

    const deps: RecoveryDeps = {
      store,
      getProvider: (id) => (id === "paystack" ? paystackProviderMock : undefined),
      creditTransaction: async (tx) => ({
        credited: true,
        credits: 0,
        naira: SUBSCRIPTION_PLANS.weekly.naira,
        plan: tx.metadata.plan,
      }),
      now: () => now,
    };

    await recordPendingIntent(deps, {
      reference: "ntusd_sub_weekly_1",
      user_id: userId,
      provider: "paystack",
      kind: "subscription",
      plan_id: "weekly",
      credits: 0,
      amount: SUBSCRIPTION_PLANS.weekly.usd,
      currency: "USD",
    });

    // Conflicting metadata.user_id must not confirm another user's payment_intents row.
    const conflictRes = await processPaymentWebhook(deps, {
      providerId: "paystack",
      rawBody: JSON.stringify({
        reference: "ntusd_sub_weekly_1",
        amount: SUBSCRIPTION_PLANS.weekly.usd,
        currency: "USD",
        metadata: { user_id: "00000000-0000-4000-8000-0000000000bb", plan: "weekly", currency: "USD" },
      }),
      headers: new Headers(),
    });
    expect(conflictRes).toEqual({ statusCode: 200, body: "ok" });
    expect((await store.getByReference("ntusd_sub_weekly_1"))?.status).toBe("pending");

    // Matching user_id confirms the payment_intents row cleanly.
    const okRes = await processPaymentWebhook(deps, {
      providerId: "paystack",
      rawBody: JSON.stringify({
        reference: "ntusd_sub_weekly_1",
        amount: SUBSCRIPTION_PLANS.weekly.usd,
        currency: "USD",
        metadata: { user_id: userId, plan: "weekly", currency: "USD" },
      }),
      headers: new Headers(),
    });
    expect(okRes).toEqual({ statusCode: 200, body: "ok" });
    const updated = await store.getByReference("ntusd_sub_weekly_1");
    expect(updated?.status).toBe("confirmed");
    expect(updated?.provider_status).toBe("success");
    expect(updated?.confirmed_at).toBe(new Date(now).toISOString());
    expect(updated?.last_checked_at).toBe(new Date(now).toISOString());
    expect(updated?.next_retry_at).toBeNull();
    expect(updated?.last_error).toBeNull();

    // Missing payment_intents table (42P01) is safely ignored.
    const missingTableDeps: RecoveryDeps = {
      ...deps,
      store: {
        ...store,
        async getByReference() {
          throw Object.assign(new Error('relation "payment_intents" does not exist'), { code: "42P01" });
        },
      },
    };
    const missingRes = await processPaymentWebhook(missingTableDeps, {
      providerId: "paystack",
      rawBody: JSON.stringify({
        reference: "ntusd_sub_weekly_1",
        amount: SUBSCRIPTION_PLANS.weekly.usd,
        currency: "USD",
        metadata: { user_id: userId, plan: "weekly", currency: "USD" },
      }),
      headers: new Headers(),
    });
    expect(missingRes).toEqual({ statusCode: 200, body: "ok" });
  });
});
