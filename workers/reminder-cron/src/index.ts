export const REMINDER_DISPATCH_URL =
  "https://njikotrade.com/api/public/push/dispatch?scope=reminders";

export const MAINTENANCE_DISPATCH_URL =
  "https://njikotrade.com/api/public/maintenance/run";

export const REMINDER_CRON_EXPRESSION = "* * * * *";
export const MAINTENANCE_CRON_EXPRESSION = "*/5 * * * *";

export type ReminderCronEnv = {
  PUSH_DISPATCH_SECRET: string;
};

export type ReminderCronController = {
  cron: string;
  scheduledTime: number;
};

export type ReminderCronDeps = {
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, "info" | "error">;
  timeoutMs?: number;
};

type DispatchSummaryResponse = {
  scope?: string;
  processed?: number;
  delivered?: number;
  alerts?: {
    claimed?: number;
    delivered?: number;
    sentRows?: number;
    cancelledRows?: number;
    failedRows?: number;
  };
};

export async function runReminderCronTick(
  controller: ReminderCronController,
  env: Partial<ReminderCronEnv>,
  deps: ReminderCronDeps = {},
): Promise<{
  status: number;
  claimed: number;
  delivered: number;
  sentRows: number;
  cancelledRows: number;
  failedRows: number;
}> {
  const logger = deps.logger ?? console;
  const secret =
    typeof env?.PUSH_DISPATCH_SECRET === "string" ? env.PUSH_DISPATCH_SECRET.trim() : "";
  if (!secret) {
    logger.error(
      JSON.stringify({
        event: "reminder_cron_misconfigured",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
        reason: "missing_dispatch_secret",
      }),
    );
    throw new Error("missing_dispatch_secret");
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 25_000;
  let response: Response;
  try {
    response = await fetchImpl(REMINDER_DISPATCH_URL, {
      method: "POST",
      headers: {
        "x-dispatch-secret": secret,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    logger.error(
      JSON.stringify({
        event: "reminder_cron_network_error",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
        error: err instanceof Error ? err.message.slice(0, 120) : "network_error",
      }),
    );
    throw err;
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    logger.error(
      JSON.stringify({
        event: "reminder_cron_http_error",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
        status: response.status,
      }),
    );
    throw new Error(`dispatch_http_${response.status}`);
  }

  const payload = (await response.json().catch(() => ({}))) as DispatchSummaryResponse;
  const claimed = Number(payload?.alerts?.claimed ?? payload?.processed ?? 0);
  const delivered = Number(payload?.alerts?.delivered ?? payload?.delivered ?? 0);
  const sentRows = Number(payload?.alerts?.sentRows ?? 0);
  const cancelledRows = Number(payload?.alerts?.cancelledRows ?? 0);
  const failedRows = Number(payload?.alerts?.failedRows ?? 0);

  logger.info(
    JSON.stringify({
      event: "reminder_cron_completed",
      scope: "reminders",
      cron: controller.cron,
      scheduledTime: controller.scheduledTime,
      status: response.status,
      claimed,
      delivered,
      sentRows,
      cancelledRows,
      failedRows,
    }),
  );

  return {
    status: response.status,
    claimed,
    delivered,
    sentRows,
    cancelledRows,
    failedRows,
  };
}

export async function runMaintenanceCronTick(
  controller: ReminderCronController,
  env: Partial<ReminderCronEnv>,
  deps: ReminderCronDeps = {},
): Promise<{ status: number; ok: boolean; refills?: unknown; reconcile?: unknown }> {
  const logger = deps.logger ?? console;
  const secret =
    typeof env?.PUSH_DISPATCH_SECRET === "string" ? env.PUSH_DISPATCH_SECRET.trim() : "";
  if (!secret) {
    logger.error(
      JSON.stringify({
        event: "maintenance_cron_misconfigured",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
        reason: "missing_dispatch_secret",
      }),
    );
    throw new Error("missing_dispatch_secret");
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 25_000;
  let response: Response;
  try {
    response = await fetchImpl(MAINTENANCE_DISPATCH_URL, {
      method: "POST",
      headers: {
        "x-dispatch-secret": secret,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    logger.error(
      JSON.stringify({
        event: "maintenance_cron_network_error",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
        error: err instanceof Error ? err.message.slice(0, 120) : "network_error",
      }),
    );
    throw err;
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    logger.error(
      JSON.stringify({
        event: "maintenance_cron_http_error",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
        status: response.status,
      }),
    );
    throw new Error(`maintenance_http_${response.status}`);
  }

  const payload = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    refills?: unknown;
    reconcile?: unknown;
  };
  logger.info(
    JSON.stringify({
      event: "maintenance_cron_completed",
      cron: controller.cron,
      scheduledTime: controller.scheduledTime,
      status: response.status,
      ok: Boolean(payload?.ok),
      refills: payload?.refills ?? null,
      reconcile: payload?.reconcile ?? null,
    }),
  );

  return {
    status: response.status,
    ok: Boolean(payload?.ok),
    refills: payload?.refills,
    reconcile: payload?.reconcile,
  };
}

export default {
  async scheduled(controller: ReminderCronController, env: ReminderCronEnv): Promise<void> {
    if (controller.cron === MAINTENANCE_CRON_EXPRESSION) {
      await runMaintenanceCronTick(controller, env);
      return;
    }
    await runReminderCronTick(controller, env);
  },
};
