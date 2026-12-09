import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLAN_LIST } from "../payments/packs";

const db = new PGlite();
const userId = "00000000-0000-4000-8000-000000000001";

beforeAll(async () => {
  await db.exec(`
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY, credits integer DEFAULT 123,
      subscription_plan text, subscription_daily_credits integer DEFAULT 0,
      subscription_credits integer DEFAULT 0, subscription_next_refill_at timestamptz,
      subscription_expires_at timestamptz
    );
    CREATE TABLE public.credit_transactions (
      user_id uuid, type text, amount integer, description text,
      reference text UNIQUE, credit_source_type text
    );
    INSERT INTO public.profiles (id) VALUES ('${userId}');
  `);
  await db.exec(readFileSync(new URL("../../../drizzle/migrations/0007_daily_subscription_refills.sql", import.meta.url), "utf8"));
});
afterAll(async () => { await db.close(); });

describe("daily subscription refill database rules", () => {
  for (const plan of PLAN_LIST) {
    it(`${plan.name} grants its allowance and replaces it daily without touching wallet credits`, async () => {
      await db.query("SELECT public.activate_subscription($1,$2,$3,$4,$5,$6)", [userId, plan.name, plan.dailyCredits, plan.days, `test-${plan.id}`, plan.naira]);
      const activated = await db.query<{ subscription_credits: number; credits: number; next_midnight: boolean }>(`
        SELECT subscription_credits, credits,
          subscription_next_refill_at = (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS next_midnight
        FROM public.profiles WHERE id = $1`, [userId]);
      expect(activated.rows[0]).toEqual({ subscription_credits: plan.dailyCredits, credits: 123, next_midnight: true });
      await db.query("UPDATE public.profiles SET subscription_credits=7, subscription_next_refill_at=now()-interval '1 day' WHERE id=$1", [userId]);
      await db.exec("SELECT public.reset_subscription_credits(); SELECT public.reset_subscription_credits();");
      const refilled = await db.query<{ subscription_credits: number; credits: number }>("SELECT subscription_credits, credits FROM public.profiles WHERE id=$1", [userId]);
      expect(refilled.rows[0]).toEqual({ subscription_credits: plan.dailyCredits, credits: 123 });
      await db.query("UPDATE public.profiles SET subscription_credits=11 WHERE id=$1", [userId]);
      await db.exec("SELECT public.reset_subscription_credits();");
      const notDue = await db.query<{ subscription_credits: number }>("SELECT subscription_credits FROM public.profiles WHERE id=$1", [userId]);
      expect(notDue.rows[0]?.subscription_credits).toBe(11);
    });
  }
  it("expires plan credits without removing permanent wallet credits", async () => {
    await db.query("UPDATE public.profiles SET subscription_expires_at=now()-interval '1 second' WHERE id=$1", [userId]);
    await db.exec("SELECT public.reset_subscription_credits();");
    const result = await db.query("SELECT subscription_credits, subscription_daily_credits, subscription_plan, subscription_next_refill_at, credits FROM public.profiles WHERE id=$1", [userId]);
    expect(result.rows[0]).toEqual({ subscription_credits: 0, subscription_daily_credits: 0, subscription_plan: null, subscription_next_refill_at: null, credits: 123 });
  });
});