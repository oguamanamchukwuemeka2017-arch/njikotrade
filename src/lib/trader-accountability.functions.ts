import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { TraderAccountabilitySummary } from "@/lib/trader-accountability";

const AccountabilityBatchInput = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(50),
});

/**
 * Public-safe batched endpoint returning aggregated community reporting consistency
 * metrics and earned accountability badges per creator (no raw private scans or PII).
 */
export const getTraderAccountabilityBatch = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => AccountabilityBatchInput.parse(input))
  .handler(async ({ data }): Promise<Record<string, TraderAccountabilitySummary>> => {
    const { getTraderAccountabilityBatchServer } = await import(
      "@/lib/trader-accountability.server"
    );
    return getTraderAccountabilityBatchServer(data.userIds);
  });
