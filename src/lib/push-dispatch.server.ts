export type PushDispatchScope = "reminders" | "all";

export type AlertDispatchSummary = {
  claimed: number;
  delivered: number;
  sentRows: number;
  cancelledRows: number;
  failedRows: number;
};

export type PushDispatchDeps = {
  expectedSecret?: () => string | undefined;
  dispatchDueScanAlerts?: (opts?: { limit?: number }) => Promise<AlertDispatchSummary>;
  dispatchDueCommunityOutcomeReminders?: (opts?: {
    limit?: number;
  }) => Promise<AlertDispatchSummary>;
  dispatchDueDmPushes?: (opts?: {
    limit?: number;
    ttlSeconds?: number;
  }) => Promise<unknown>;
  campaignForNow?: () => any;
  runEngagementCampaign?: (kind: any) => Promise<unknown>;
  createDefaultRecoveryDeps?: () => any;
  reconcileDuePendingPayments?: (deps: any, opts?: { limit?: number }) => Promise<unknown>;
  logger?: Pick<Console, "info" | "error">;
};

export async function timingSafeSecretMatch(
  expected: string | undefined,
  provided: string | null,
): Promise<boolean> {
  if (!expected || !provided) return false;
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
  ]);
  const a = new Uint8Array(hashA);
  const b = new Uint8Array(hashB);
  let diff = expected.length === provided.length ? 0 : 1;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function parseDispatchScope(requestUrl: string): PushDispatchScope | null {
  try {
    const u = new URL(requestUrl);
    const raw = u.searchParams.get("scope");
    if (raw === null || raw === "all") return "all";
    if (raw === "reminders") return "reminders";
    return null;
  } catch {
    return null;
  }
}

export async function handlePushDispatchRequest(
  request: Request,
  deps: PushDispatchDeps = {},
): Promise<Response> {
  const logger = deps.logger ?? console;
  const expected = deps.expectedSecret
    ? deps.expectedSecret()
    : process.env["PUSH_DISPATCH_SECRET"];
  const provided = request.headers.get("x-dispatch-secret");

  if (!(await timingSafeSecretMatch(expected, provided))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const scope = parseDispatchScope(request.url);
  if (!scope) {
    return Response.json({ error: "invalid_scope" }, { status: 400 });
  }

  let alertDispatch: AlertDispatchSummary;
  try {
    const dispatchFn =
      deps.dispatchDueScanAlerts ??
      (await import("@/lib/scan-reminders.server")).dispatchDueScanAlerts;
    alertDispatch = await dispatchFn({ limit: 200 });
  } catch (err) {
    logger.error(
      JSON.stringify({
        event: "push_dispatch_failed",
        scope,
        error: err instanceof Error ? err.message.slice(0, 120) : "dispatch_failed",
      }),
    );
    return Response.json({ error: "dispatch_failed" }, { status: 500 });
  }

  const delivered = alertDispatch.delivered;

  const shouldRunCommunityReminders =
    Boolean(deps.dispatchDueCommunityOutcomeReminders) || !deps.dispatchDueScanAlerts;
  let communityDispatch: AlertDispatchSummary | null = null;
  if (shouldRunCommunityReminders) {
    try {
      const communityFn =
        deps.dispatchDueCommunityOutcomeReminders ??
        (await import("@/lib/community-outcome-reminders.server"))
          .dispatchDueCommunityOutcomeReminders;
      communityDispatch = await communityFn({ limit: 100 });
    } catch (err) {
      logger.error(
        JSON.stringify({
          event: "community_reminder_dispatch_failed",
          scope,
          error: err instanceof Error ? err.message.slice(0, 120) : "dispatch_failed",
        }),
      );
      communityDispatch = null;
    }
  }

  const shouldRunDmDispatches =
    Boolean(deps.dispatchDueDmPushes) || !deps.dispatchDueScanAlerts;
  let dmPushDispatch: unknown = null;
  if (shouldRunDmDispatches) {
    try {
      const dmFn =
        deps.dispatchDueDmPushes ??
        (await import("@/lib/dm-push.server")).dispatchDueDmPushNotifications;
      dmPushDispatch = await dmFn({ limit: 20 });
    } catch (err) {
      logger.error(
        JSON.stringify({
          event: "dm_push_dispatch_failed",
          scope,
          error: err instanceof Error ? err.message.slice(0, 120) : "dispatch_failed",
        }),
      );
      dmPushDispatch = null;
    }
  }

  const totalClaimed = alertDispatch.claimed + (communityDispatch?.claimed ?? 0);
  const totalDelivered = delivered + (communityDispatch?.delivered ?? 0);

  if (scope === "reminders") {
    logger.info(
      JSON.stringify({
        event: "push_dispatch_completed",
        scope: "reminders",
        claimed: alertDispatch.claimed,
        delivered,
        sentRows: alertDispatch.sentRows,
        cancelledRows: alertDispatch.cancelledRows,
        failedRows: alertDispatch.failedRows,
        ...(communityDispatch ? { communityReminders: communityDispatch } : {}),
        ...(dmPushDispatch ? { dmPushes: dmPushDispatch } : {}),
      }),
    );
    return Response.json({
      scope: "reminders",
      processed: totalClaimed,
      delivered: totalDelivered,
      alerts: alertDispatch,
      ...(communityDispatch ? { communityReminders: communityDispatch } : {}),
      ...(dmPushDispatch ? { dmPushes: dmPushDispatch } : {}),
    });
  }

  // Full dispatch path (`scope=all` / default): preserves engagement & payment recovery hooks.
  let engagement: unknown = { skipped: true };
  try {
    const engMod =
      deps.campaignForNow && deps.runEngagementCampaign
        ? {
            campaignForNow: deps.campaignForNow,
            runEngagementCampaign: deps.runEngagementCampaign,
          }
        : await import("@/lib/engagement.server");
    const kind = engMod.campaignForNow();
    if (kind) engagement = await engMod.runEngagementCampaign(kind);
  } catch (err) {
    engagement = { error: err instanceof Error ? err.message : "engagement failed" };
  }

  let paymentReconcile: unknown = { skipped: true };
  try {
    const payMod =
      deps.createDefaultRecoveryDeps && deps.reconcileDuePendingPayments
        ? {
            createDefaultRecoveryDeps: deps.createDefaultRecoveryDeps,
            reconcileDuePendingPayments: deps.reconcileDuePendingPayments,
          }
        : await import("@/lib/payments/recovery.server");
    paymentReconcile = await payMod.reconcileDuePendingPayments(
      payMod.createDefaultRecoveryDeps(),
      { limit: 15 },
    );
  } catch (err) {
    paymentReconcile = { error: err instanceof Error ? err.message : "reconcile failed" };
  }

    logger.info(
      JSON.stringify({
        event: "push_dispatch_completed",
        scope: "all",
        claimed: alertDispatch.claimed,
        delivered,
        sentRows: alertDispatch.sentRows,
        cancelledRows: alertDispatch.cancelledRows,
        failedRows: alertDispatch.failedRows,
        ...(communityDispatch ? { communityReminders: communityDispatch } : {}),
        ...(dmPushDispatch ? { dmPushes: dmPushDispatch } : {}),
      }),
    );

  return Response.json({
    scope: "all",
    processed: totalClaimed,
    delivered: totalDelivered,
    alerts: alertDispatch,
    ...(communityDispatch ? { communityReminders: communityDispatch } : {}),
    ...(dmPushDispatch ? { dmPushes: dmPushDispatch } : {}),
    engagement,
    paymentReconcile,
  });
}
