import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Direct BEP-20 USDT checkout for any plan. */
export const createBlockBeeSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { plan: "weekly" | "monthly" | "yearly" }) => z.object({ plan: z.enum(["weekly", "monthly", "yearly"]) }).parse(data))
  .handler(async ({ data, context }) => {
    const { assertCurrencyEnabled } = await import("@/lib/payments/flags.server");
    await assertCurrencyEnabled("USDT");
    const { createBep20Deposit } = await import("@/lib/payments/adapters/blockbee.server");
    return createBep20Deposit({ userId: context.userId, plan: data.plan, origin: new URL(getRequest().url).origin });
  });

/** Status reads never grant credits; only the BlockBee callback activates a plan. */
export const getBlockBeeStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { reference: string }) => z.object({ reference: z.string().regex(/^ntbb_[0-9a-f-]{36}_(weekly|monthly|yearly)_[0-9a-f-]{36}$/) }).parse(data))
  .handler(async ({ data, context }) => {
    const { data: tx, error } = await context.supabase.from("credit_transactions")
      .select("reference").eq("reference", data.reference).eq("user_id", context.userId).maybeSingle();
    if (error) throw new Error("Unable to check payment activation. Please retry.");
    return { activated: Boolean(tx) };
  });
