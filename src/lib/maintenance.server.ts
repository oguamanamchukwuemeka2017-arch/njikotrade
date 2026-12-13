import { timingSafeSecretMatch } from "@/lib/push-dispatch.server";

export type MaintenanceTaskScope = "all" | "refills" | "reconcile" | "notifications";

export type RefillBatchSummary = {
  skipped_busy: boolean;
  scanned: number;
  refilled: number;
  already_full: number;
  expired_cleared: number;
  credits_added: number;
};

export type ReconcileBatchSummary = {
  skipped_busy: boolean;
  scanned: number;
  recovered_completed: number;
  refunded: number;
  skipped: number;
};

export type SubscriptionNotificationsBatchSummary = {
  claimed: number;
  delivered: number;
  sentRows: number;
  cancelledRows: number;
  failedRows: number;
};

export type MaintenanceRunDeps = {
  expectedSecret?: () => string | undefined;
  runDailySubscriptionRefills?: (limit: number) => Promise<RefillBatchSummary>;
  reconcileStaleScanJobs?: (limit: number, staleAfterSeconds: number) => Promise<ReconcileBatchSummary>;
  dispatchSubscriptionNotifications?: (
    limit: number,
  ) => Promise<SubscriptionNotificationsBatchSummary>;
  logger?: Pick<Console, "info" | "error">;
};

export function parseMaintenanceTask(requestUrl: string): MaintenanceTaskScope | null {
  try {
    const u = new URL(requestUrl);
    const raw = u.searchParams.get("task");
    if (raw === null || raw === "all") return "all";
    if (raw === "refills" || raw === "reconcile" || raw === "notifications") return raw;
    return null;
  } catch {
    return null;
  }
}

export async function handleMaintenanceRunRequest(
  request: Request,
  deps: MaintenanceRunDeps = {},
): Promise<Response> {
  const logger = deps.logger ?? console;
  const expected = deps.expectedSecret
    ? deps.expectedSecret()
    : process.env["PUSH_DISPATCH_SECRET"];
  const provided = request.headers.get("x-dispatch-secret");

  if (!(await timingSafeSecretMatch(expected, provided))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const task = parseMaintenanceTask(request.url);
  if (!task) {
    return Response.json({ error: "invalid_task" }, { status: 400 });
  }

  const runRefills = task === "all" || task === "refills";
  const runReconcile = task === "all" || task === "reconcile";
  const runNotifications =
    task === "notifications" ||
    (task === "all" &&
      (Boolean(deps.dispatchSubscriptionNotifications) ||
        (!deps.runDailySubscriptionRefills && !deps.reconcileStaleScanJobs)));

  let refills: RefillBatchSummary | { error: string } | null = null;
  let refillsOk = !runRefills;
  if (runRefills) {
    try {
      const refillFn =
        deps.runDailySubscriptionRefills ??
        (async (limit: number) => {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { data, error } = await supabaseAdmin.rpc("run_daily_subscription_refills", {
            _limit: limit,
          });
          if (error) throw new Error(error.message || "refill_rpc_error");
          const r = (data ?? {}) as Record<string, any>;
          return {
            skipped_busy: Boolean(r.skipped_busy),
            scanned: Number(r.scanned ?? 0),
            refilled: Number(r.refilled ?? 0),
            already_full: Number(r.already_full ?? 0),
            expired_cleared: Number(r.expired_cleared ?? 0),
            credits_added: Number(r.credits_added ?? 0),
          };
        });
      refills = await refillFn(200);
      refillsOk = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 120) : "refill_failed";
      refills = { error: msg };
      logger.error(JSON.stringify({ event: "maintenance_refills_failed", task, error: msg }));
    }
  }

  let reconcile: ReconcileBatchSummary | { error: string } | null = null;
  let reconcileOk = !runReconcile;
  if (runReconcile) {
    try {
      const reconcileFn =
        deps.reconcileStaleScanJobs ??
        (async (limit: number, staleAfterSeconds: number) => {
          const { reconcileStaleScanJobsBatch } = await import("@/lib/scan-recovery.server");
          const res = await reconcileStaleScanJobsBatch({ limit, staleAfterSeconds });
          if (!res) throw new Error("reconcile_rpc_error");
          return res;
        });
      reconcile = await reconcileFn(50, 210);
      reconcileOk = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 120) : "reconcile_failed";
      reconcile = { error: msg };
      logger.error(JSON.stringify({ event: "maintenance_reconcile_failed", task, error: msg }));
    }
  }

  let notifications: SubscriptionNotificationsBatchSummary | { error: string } | null = null;
  let notificationsOk = !runNotifications;
  if (runNotifications) {
    try {
      const notifFn =
        deps.dispatchSubscriptionNotifications ??
        (async (limit: number) => {
          const { dispatchDueSubscriptionNotifications } = await import(
            "@/lib/subscription-notifications.server"
          );
          return dispatchDueSubscriptionNotifications({ limit });
        });
      notifications = await notifFn(200);
      notificationsOk = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 120) : "notifications_failed";
      notifications = { error: msg };
      logger.error(
        JSON.stringify({ event: "maintenance_subscription_notifications_failed", task, error: msg }),
      );
    }
  }

  const allFailed = !refillsOk && !reconcileOk && !notificationsOk;
  logger.info(
    JSON.stringify({
      event: "maintenance_run_completed",
      task,
      refillsOk,
      reconcileOk,
      ...(runNotifications ? { notificationsOk } : {}),
      ...(refills && !("error" in refills) ? { refills } : {}),
      ...(reconcile && !("error" in reconcile) ? { reconcile } : {}),
      ...(notifications && !("error" in notifications)
        ? { subscriptionNotifications: notifications }
        : {}),
    }),
  );

  return Response.json(
    {
      ok: refillsOk && reconcileOk && notificationsOk,
      task,
      ...(runRefills ? { refills } : {}),
      ...(runReconcile ? { reconcile } : {}),
      ...(runNotifications ? { subscriptionNotifications: notifications } : {}),
    },
    { status: allFailed ? 500 : 200 },
  );
}
