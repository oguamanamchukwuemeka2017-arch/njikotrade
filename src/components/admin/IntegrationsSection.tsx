import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  Loader2,
  RotateCw,
  Server,
  ShieldOff,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AdminActionConfirmDialog } from "@/components/admin/AdminConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  getGeminiConfigSummary,
  getPaymentProviderSummary,
  saveGeminiKeyConfig,
  savePaymentProviderConfig,
  testSavedGeminiKey,
  type PaymentProviderId,
} from "@/lib/admin-credentials.functions";
import { useAdminStepUp } from "@/lib/admin-stepup";
import { GEMINI_KEY_ERROR, geminiKeyStatus, testGeminiKey } from "@/lib/ai-config.functions";
import { usePaymentFlags, type PaymentFlags } from "@/lib/payment-flags";
import { cn } from "@/lib/utils";

type ErrorBoundaryProps = {
  title?: string;
  children: ReactNode;
  onReset?: () => void;
};

type ErrorBoundaryState = {
  error: Error | null;
};

/**
 * Isolates render/runtime failures inside Admin Integrations so a broken card
 * or unexpected client error never crashes the entire `/admin` route.
 */
export class IntegrationsErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error ?? "Unexpected error")) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[admin/integrations] Render error caught by boundary:", error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="rounded-2xl border border-destructive/50 bg-destructive/5 p-4 text-xs text-foreground"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="font-bold text-destructive">
                {this.props.title ?? "Integrations section failed to render"}
              </div>
              <p className="break-words text-[11px] text-muted-foreground">
                {this.state.error.message || "An unexpected client error occurred."}
              </p>
              <div className="pt-1">
                <Button size="sm" variant="outline" onClick={this.handleReset}>
                  <RotateCw className="mr-1.5 h-3.5 w-3.5" />
                  Try again
                </Button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function IntegrationsSection() {
  const qc = useQueryClient();
  const paymentFlags = usePaymentFlags();

  const resetIntegrationsQueries = () => {
    void qc.invalidateQueries({ queryKey: ["payment_provider_config"] });
    void qc.invalidateQueries({ queryKey: ["ai_provider_config", "gemini"] });
    void qc.invalidateQueries({ queryKey: ["gemini-key-status"] });
  };

  return (
    <IntegrationsErrorBoundary title="Integrations failed to load" onReset={resetIntegrationsQueries}>
      <div className="space-y-4">
        <IntegrationsErrorBoundary title="Market-data provider card failed to load">
          <MarketDataProviderCard />
        </IntegrationsErrorBoundary>
        <IntegrationsErrorBoundary title="Korapay configuration card failed to load">
          <ProviderConfigCard provider="korapay" label="Korapay" paymentFlags={paymentFlags.data} />
        </IntegrationsErrorBoundary>
        <IntegrationsErrorBoundary title="Paystack configuration card failed to load">
          <ProviderConfigCard provider="paystack" label="Paystack" paymentFlags={paymentFlags.data} />
        </IntegrationsErrorBoundary>
        <IntegrationsErrorBoundary title="BlockBee configuration card failed to load">
          <BlockBeeConfigCard paymentFlags={paymentFlags.data} />
        </IntegrationsErrorBoundary>
        <IntegrationsErrorBoundary title="NOWPayments (Crypto) configuration card failed to load">
          <CryptoConfigCard />
        </IntegrationsErrorBoundary>
        <IntegrationsErrorBoundary title="Gemini API key card failed to load">
          <GeminiKeyCard />
        </IntegrationsErrorBoundary>
      </div>
    </IntegrationsErrorBoundary>
  );
}

function StatusPill({
  label,
  tone = "neutral",
}: {
  label: string;
  tone?: "active" | "warning" | "neutral";
}) {
  return (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide",
        tone === "active"
          ? "border-primary/40 bg-primary/10 text-primary"
          : tone === "warning"
            ? "border-warning/40 bg-warning/10 text-warning"
            : "border-border/60 bg-secondary text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}

function QueryErrorBanner({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const message = error instanceof Error ? error.message : "Could not load configuration";
  return (
    <div
      role="alert"
      className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-[11px] text-destructive"
    >
      <span className="min-w-0 truncate">{message}</span>
      <Button size="sm" variant="outline" className="h-7 shrink-0 px-2.5 text-[11px]" onClick={onRetry}>
        <RotateCw className="mr-1 h-3 w-3" /> Retry
      </Button>
    </div>
  );
}

function MarketDataProviderCard() {
  return (
    <div className="rounded-2xl border border-dashed border-border/60 bg-card p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Server className="h-4 w-4 text-muted-foreground" /> Market-data provider
        </div>
        <StatusPill label="Not connected" tone="neutral" />
      </div>
      <div className="mt-2 text-[11px] text-muted-foreground">
        No provider connected. Connect a market-data provider to enable auto-settlement of shared trades. Nothing is
        wired up yet.
      </div>
    </div>
  );
}

type PendingProviderClear = {
  field: "secretKeyTest" | "secretKeyLive" | "ipnSecretTest" | "ipnSecretLive";
  label: string;
};

function buildClearPatch(field: PendingProviderClear["field"]): Record<string, boolean> {
  if (field === "secretKeyTest") return { clearSecretKeyTest: true };
  if (field === "secretKeyLive") return { clearSecretKeyLive: true };
  if (field === "ipnSecretTest") return { clearIpnSecretTest: true };
  return { clearIpnSecretLive: true };
}

function ProviderConfigCard({
  provider,
  label,
  paymentFlags,
}: {
  provider: "korapay" | "paystack";
  label: string;
  paymentFlags?: PaymentFlags;
}) {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const cfgQ = useQuery({
    queryKey: ["payment_provider_config", provider, token],
    queryFn: async () => {
      try {
        return await getPaymentProviderSummary({ data: { stepUpToken: token ?? undefined, provider } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [pkTest, setPkTest] = useState("");
  const [skTest, setSkTest] = useState("");
  const [pkLive, setPkLive] = useState("");
  const [skLive, setSkLive] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [showTest, setShowTest] = useState(false);
  const [showLive, setShowLive] = useState(false);
  const [pendingClear, setPendingClear] = useState<PendingProviderClear | null>(null);

  useEffect(() => {
    if (!cfgQ.data) return;
    setPkTest(cfgQ.data.publicKeyTest ?? "");
    setPkLive(cfgQ.data.publicKeyLive ?? "");
    setWebhookUrl(cfgQ.data.webhookUrl ?? "");
  }, [cfgQ.data]);

  const save = useMutation({
    mutationFn: async (patch: Record<string, string | boolean | null>) => {
      await savePaymentProviderConfig({
        data: {
          stepUpToken: token ?? undefined,
          provider: provider as PaymentProviderId,
          ...patch,
        },
      });
    },
    onSuccess: (_data, vars) => {
      setSkTest("");
      setSkLive("");
      setPendingClear(null);
      const cleared = vars.clearSecretKeyTest || vars.clearSecretKeyLive;
      toast.success(cleared ? `${label} secret removed` : `${label} settings saved`);
      void qc.invalidateQueries({ queryKey: ["payment_provider_config", provider] });
    },
    onError: (e: unknown) => {
      setPendingClear(null);
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });

  const isLive = Boolean(cfgQ.data?.live);
  const activeHas = isLive ? cfgQ.data?.hasSecretLive : cfgQ.data?.hasSecretTest;
  const mismatch =
    Boolean(activeHas) && (isLive ? cfgQ.data?.secretLiveMatchesPrefix : cfgQ.data?.secretTestMatchesPrefix) === false;
  const missingActive = !cfgQ.isLoading && !cfgQ.isError && !activeHas;

  const isPaystackDisabled = provider === "paystack" && paymentFlags?.usd_enabled === false;
  const providerStatus =
    provider === "korapay"
      ? { label: "Active · previously verified", tone: "active" as const }
      : isPaystackDisabled
        ? { label: "Disabled under current configuration", tone: "neutral" as const }
        : { label: paymentFlags?.usd_enabled ? "Enabled in settings" : "Unverified", tone: "warning" as const };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">{label} configuration</div>
        <div className="flex items-center gap-2">
          <StatusPill label={providerStatus.label} tone={providerStatus.tone} />
          {cfgQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
      </div>
      {cfgQ.isError ? <QueryErrorBanner error={cfgQ.error} onRetry={() => void cfgQ.refetch()} /> : null}
      {isPaystackDisabled && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          USD Paystack checkout is currently disabled in platform payment settings.
        </p>
      )}
      <div className="mt-3 flex items-center justify-between rounded-xl border border-border/60 bg-background/40 p-3">
        <div>
          <div className="text-xs font-semibold">Environment</div>
          <div className="text-[11px] text-muted-foreground">{isLive ? "Live" : "Test"}</div>
        </div>
        <Switch
          aria-label={`${label} live environment`}
          checked={isLive}
          disabled={save.isPending}
          onCheckedChange={(v) => save.mutate({ live: v })}
        />
      </div>
      {mismatch ? (
        <div className="mt-2 flex items-start gap-2 rounded-xl border border-destructive/60 bg-destructive/10 p-3 text-[11px] font-semibold leading-relaxed text-destructive">
          <ShieldOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Key mismatch — your saved key appears to be a {isLive ? "test" : "live"} key but Environment is set to{" "}
            {isLive ? "Live" : "Test"}.
          </span>
        </div>
      ) : null}
      {missingActive && !isPaystackDisabled ? (
        <div className="mt-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-[11px] leading-relaxed text-destructive">
          No {isLive ? "live" : "test"} secret key saved — the server will fall back to the environment secret, whose
          mode is unverified.
        </div>
      ) : null}
      <div className="mt-2 space-y-2">
        <div className="pt-1 text-[10px] uppercase tracking-widest text-muted-foreground">
          Test keys {isLive ? "" : "(active)"}
        </div>
        <EditableField
          label="Public key (test)"
          value={pkTest}
          onChange={setPkTest}
          placeholder="pk_test_…"
          onSave={() => save.mutate({ publicKeyTest: pkTest.trim() || null })}
          saving={save.isPending}
        />
        <EditableField
          label={
            cfgQ.data?.hasSecretTest
              ? `Secret key (test) · saved ${cfgQ.data.secretTestMasked ?? "configured"}`
              : "Secret key (test)"
          }
          value={skTest}
          onChange={setSkTest}
          placeholder={
            cfgQ.data?.hasSecretTest
              ? `Saved ${cfgQ.data.secretTestMasked ?? ""} — leave blank to preserve`
              : "sk_test_…"
          }
          type={showTest ? "text" : "password"}
          onSave={() =>
            skTest.trim()
              ? save.mutate({ secretKeyTest: skTest.trim() })
              : toast.error("Enter a new secret to replace the saved one")
          }
          saving={save.isPending}
          adornment={
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
                onClick={() => setShowTest((s) => !s)}
                aria-label={showTest ? "Hide test secret key" : "Show test secret key"}
              >
                {showTest ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </Button>
              {cfgQ.data?.hasSecretTest ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 shrink-0 text-destructive hover:text-destructive"
                  disabled={save.isPending}
                  onClick={() => setPendingClear({ field: "secretKeyTest", label: `${label} test secret key` })}
                  aria-label={`Remove ${label} test secret key`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
          }
        />
        <div className="pt-2 text-[10px] uppercase tracking-widest text-muted-foreground">
          Live keys {isLive ? "(active)" : ""}
        </div>
        <EditableField
          label="Public key (live)"
          value={pkLive}
          onChange={setPkLive}
          placeholder="pk_live_…"
          onSave={() => save.mutate({ publicKeyLive: pkLive.trim() || null })}
          saving={save.isPending}
        />
        <EditableField
          label={
            cfgQ.data?.hasSecretLive
              ? `Secret key (live) · saved ${cfgQ.data.secretLiveMasked ?? "configured"}`
              : "Secret key (live)"
          }
          value={skLive}
          onChange={setSkLive}
          placeholder={
            cfgQ.data?.hasSecretLive
              ? `Saved ${cfgQ.data.secretLiveMasked ?? ""} — leave blank to preserve`
              : "sk_live_…"
          }
          type={showLive ? "text" : "password"}
          onSave={() =>
            skLive.trim()
              ? save.mutate({ secretKeyLive: skLive.trim() })
              : toast.error("Enter a new secret to replace the saved one")
          }
          saving={save.isPending}
          adornment={
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
                onClick={() => setShowLive((s) => !s)}
                aria-label={showLive ? "Hide live secret key" : "Show live secret key"}
              >
                {showLive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </Button>
              {cfgQ.data?.hasSecretLive ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 shrink-0 text-destructive hover:text-destructive"
                  disabled={save.isPending}
                  onClick={() => setPendingClear({ field: "secretKeyLive", label: `${label} live secret key` })}
                  aria-label={`Remove ${label} live secret key`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
          }
        />
        <div className="pt-2" />
        <EditableField
          label="Webhook URL"
          value={webhookUrl}
          onChange={setWebhookUrl}
          placeholder={`https://njikotrade.com/api/public/payments/${provider}`}
          onSave={() => save.mutate({ webhookUrl: webhookUrl.trim() || null })}
          saving={save.isPending}
        />
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
        The payment server reads the pair matching the Environment toggle at runtime (cached ~30s). Secret keys are
        write-only and never sent to the browser.
      </p>

      <AdminActionConfirmDialog
        open={Boolean(pendingClear)}
        onOpenChange={(open) => {
          if (!open) setPendingClear(null);
        }}
        title="Remove saved secret?"
        targetLabel={pendingClear?.label}
        actionDescription="This clears the stored secret from payment provider configuration. Empty inputs preserve existing secrets; only confirming here removes it."
        confirmLabel="Remove secret"
        destructive
        pending={save.isPending}
        onConfirm={() => {
          if (!pendingClear) return;
          save.mutate(buildClearPatch(pendingClear.field));
        }}
      />
    </div>
  );
}

/** BlockBee — direct BEP-20 USDT subscription checkout. API key → secret_key_live. */
function BlockBeeConfigCard({ paymentFlags }: { paymentFlags?: PaymentFlags }) {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const cfgQ = useQuery({
    queryKey: ["payment_provider_config", "blockbee", token],
    queryFn: async () => {
      try {
        return await getPaymentProviderSummary({ data: { stepUpToken: token ?? undefined, provider: "blockbee" } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const save = useMutation({
    mutationFn: async (opts: { remove?: boolean }) => {
      if (opts.remove) {
        await savePaymentProviderConfig({
          data: { stepUpToken: token ?? undefined, provider: "blockbee", clearSecretKeyLive: true },
        });
        return;
      }
      if (!apiKey.trim()) throw new Error("Enter a new API key to replace the saved one");
      await savePaymentProviderConfig({
        data: { stepUpToken: token ?? undefined, provider: "blockbee", secretKeyLive: apiKey.trim(), live: true },
      });
    },
    onSuccess: (_data, vars) => {
      setApiKey("");
      setConfirmRemove(false);
      toast.success(vars.remove ? "BlockBee API key removed" : "BlockBee settings saved");
      void qc.invalidateQueries({ queryKey: ["payment_provider_config", "blockbee"] });
    },
    onError: (e: unknown) => {
      setConfirmRemove(false);
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });

  const blockBeeConfigured = Boolean(cfgQ.data?.hasSecretLive);
  const blockBeeStatus = blockBeeConfigured
    ? "Configured · live settlement unverified"
    : "Unconfigured in admin · live settlement unverified";

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">BlockBee (USDT BEP-20) configuration</div>
        <div className="flex items-center gap-2">
          <StatusPill label={blockBeeStatus} tone="warning" />
          {cfgQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
      </div>
      {cfgQ.isError ? <QueryErrorBanner error={cfgQ.error} onRetry={() => void cfgQ.refetch()} /> : null}
      <p className="mt-1 text-[11px] text-muted-foreground">
        All USDT subscriptions use BlockBee direct BEP-20 deposits. Callback settlement arrives at
        https://njikotrade.com/api/public/payments/blockbee; live end-to-end settlement remains unverified here
        {paymentFlags?.usdt_enabled === false ? " (USDT checkout currently disabled in payment settings)." : "."}
      </p>
      <div className="mt-2">
        <EditableField
          label={cfgQ.data?.hasSecretLive ? `API key (saved ${cfgQ.data.secretLiveMasked ?? ""})` : "API key"}
          value={apiKey}
          onChange={setApiKey}
          type={showKey ? "text" : "password"}
          placeholder={cfgQ.data?.hasSecretLive ? "Enter new key to replace (write-only)" : undefined}
          onSave={() => save.mutate({})}
          saving={save.isPending}
          adornment={
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
                onClick={() => setShowKey((s) => !s)}
                aria-label={showKey ? "Hide BlockBee API key" : "Show BlockBee API key"}
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </Button>
              {cfgQ.data?.hasSecretLive ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 shrink-0 text-destructive hover:text-destructive"
                  disabled={save.isPending}
                  onClick={() => setConfirmRemove(true)}
                  aria-label="Remove BlockBee API key"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
          }
        />
      </div>

      <AdminActionConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove BlockBee API key?"
        targetLabel="BlockBee (USDT BEP-20) API key"
        actionDescription="This clears the saved BlockBee API key from admin configuration."
        confirmLabel="Remove API key"
        destructive
        pending={save.isPending}
        onConfirm={() => save.mutate({ remove: true })}
      />
    </div>
  );
}

/** Crypto (USDT) gateway — NOWPayments. API key → secret_key_*, IPN secret → public_key_*. */
function CryptoConfigCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const cfgQ = useQuery({
    queryKey: ["payment_provider_config", "crypto", token],
    queryFn: async () => {
      try {
        return await getPaymentProviderSummary({ data: { stepUpToken: token ?? undefined, provider: "crypto" } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [merchantId, setMerchantId] = useState("");
  const [apiTest, setApiTest] = useState("");
  const [ipnTest, setIpnTest] = useState("");
  const [apiLive, setApiLive] = useState("");
  const [ipnLive, setIpnLive] = useState("");
  const [showFields, setShowFields] = useState<Record<string, boolean>>({});
  const [pendingClear, setPendingClear] = useState<PendingProviderClear | null>(null);

  useEffect(() => {
    if (!cfgQ.data) return;
    setMerchantId(cfgQ.data.publicKey ?? "");
  }, [cfgQ.data]);

  const save = useMutation({
    mutationFn: async (patch: Record<string, string | boolean | null>) => {
      await savePaymentProviderConfig({
        data: { stepUpToken: token ?? undefined, provider: "crypto", ...patch },
      });
    },
    onSuccess: (_data, vars) => {
      setApiTest("");
      setIpnTest("");
      setApiLive("");
      setIpnLive("");
      setPendingClear(null);
      const cleared =
        vars.clearSecretKeyTest || vars.clearSecretKeyLive || vars.clearIpnSecretTest || vars.clearIpnSecretLive;
      toast.success(cleared ? "Crypto secret removed" : "Crypto settings saved");
      void qc.invalidateQueries({ queryKey: ["payment_provider_config", "crypto"] });
    },
    onError: (e: unknown) => {
      setPendingClear(null);
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });

  const isLive = Boolean(cfgQ.data?.live);
  const toggleShow = (col: string) => setShowFields((prev) => ({ ...prev, [col]: !prev[col] }));

  const renderField = (
    label: string,
    v: string,
    set: (s: string) => void,
    col: string,
    secret = false,
    savedHint?: string | null,
    clearField?: PendingProviderClear["field"],
  ) => {
    const visible = Boolean(showFields[col]);
    return (
      <EditableField
        label={savedHint ? `${label} (saved ${savedHint})` : label}
        value={v}
        onChange={set}
        type={secret && !visible ? "password" : "text"}
        placeholder={savedHint ? "Enter new value to replace (write-only)" : undefined}
        onSave={() => {
          if (secret && !v.trim()) {
            toast.error("Enter a new value to replace the saved one");
            return;
          }
          save.mutate({ [col]: v.trim() || null });
        }}
        saving={save.isPending}
        adornment={
          secret ? (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
                onClick={() => toggleShow(col)}
                aria-label={visible ? `Hide ${label}` : `Show ${label}`}
              >
                {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </Button>
              {savedHint && clearField ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 shrink-0 text-destructive hover:text-destructive"
                  disabled={save.isPending}
                  onClick={() => setPendingClear({ field: clearField, label: `NOWPayments ${label}` })}
                  aria-label={`Remove ${label}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      />
    );
  };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">Crypto (USDT) configuration</div>
        <div className="flex items-center gap-2">
          <StatusPill label="Legacy integration" tone="neutral" />
          {cfgQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
      </div>
      {cfgQ.isError ? <QueryErrorBanner error={cfgQ.error} onRetry={() => void cfgQ.refetch()} /> : null}
      <p className="mt-1 text-[11px] text-muted-foreground">
        NOWPayments · legacy integration retained for historical records (BlockBee handles active BEP-20 USDT
        checkouts). Callback URL: https://njikotrade.com/api/public/payments/crypto
      </p>
      <div className="mt-3 flex items-center justify-between rounded-xl border border-border/60 bg-background/40 p-3">
        <div>
          <div className="text-xs font-semibold">Environment</div>
          <div className="text-[11px] text-muted-foreground">{isLive ? "Live" : "Sandbox"}</div>
        </div>
        <Switch
          aria-label="NOWPayments live environment"
          checked={isLive}
          disabled={save.isPending}
          onCheckedChange={(v) => save.mutate({ live: v })}
        />
      </div>
      <div className="mt-2 space-y-2">
        {renderField("Merchant ID", merchantId, setMerchantId, "publicKey")}
        <div className="pt-1 text-[10px] uppercase tracking-widest text-muted-foreground">
          Sandbox {isLive ? "" : "(active)"}
        </div>
        {renderField(
          "API key (sandbox)",
          apiTest,
          setApiTest,
          "secretKeyTest",
          true,
          cfgQ.data?.hasSecretTest ? cfgQ.data.secretTestMasked : null,
          "secretKeyTest",
        )}
        {renderField(
          "IPN secret (sandbox)",
          ipnTest,
          setIpnTest,
          "ipnSecretTest",
          true,
          cfgQ.data?.hasIpnTest ? cfgQ.data.ipnTestMasked : null,
          "ipnSecretTest",
        )}
        <div className="pt-1 text-[10px] uppercase tracking-widest text-muted-foreground">
          Live {isLive ? "(active)" : ""}
        </div>
        {renderField(
          "API key (live)",
          apiLive,
          setApiLive,
          "secretKeyLive",
          true,
          cfgQ.data?.hasSecretLive ? cfgQ.data.secretLiveMasked : null,
          "secretKeyLive",
        )}
        {renderField(
          "IPN secret (live)",
          ipnLive,
          setIpnLive,
          "ipnSecretLive",
          true,
          cfgQ.data?.hasIpnLive ? cfgQ.data.ipnLiveMasked : null,
          "ipnSecretLive",
        )}
      </div>

      <AdminActionConfirmDialog
        open={Boolean(pendingClear)}
        onOpenChange={(open) => {
          if (!open) setPendingClear(null);
        }}
        title="Remove NOWPayments secret?"
        targetLabel={pendingClear?.label}
        actionDescription="This clears the stored credential from NOWPayments configuration. Empty inputs preserve existing secrets."
        confirmLabel="Remove secret"
        destructive
        pending={save.isPending}
        onConfirm={() => {
          if (!pendingClear) return;
          save.mutate(buildClearPatch(pendingClear.field));
        }}
      />
    </div>
  );
}

function GeminiKeyCard() {
  const qc = useQueryClient();
  const { token, handleStepUpError } = useAdminStepUp();
  const cfgQ = useQuery({
    queryKey: ["ai_provider_config", "gemini", token],
    queryFn: async () => {
      try {
        return await getGeminiConfigSummary({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });
  const statusQ = useQuery({
    queryKey: ["gemini-key-status", token],
    queryFn: async () => {
      try {
        return await geminiKeyStatus({ data: { stepUpToken: token ?? undefined } });
      } catch (e) {
        handleStepUpError(e);
        throw e;
      }
    },
  });

  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [testing, setTesting] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const saved = cfgQ.data?.customConfigured ? (cfgQ.data.customMasked ?? "configured") : "";
  const masked = saved || "none";

  const save = useMutation({
    mutationFn: async (value: string | null) => {
      if (value && !value.startsWith("AIzaSy")) throw new Error(GEMINI_KEY_ERROR);
      await saveGeminiKeyConfig({
        data: value
          ? { stepUpToken: token ?? undefined, apiKey: value }
          : { stepUpToken: token ?? undefined, remove: true },
      });
    },
    onSuccess: (_data, value) => {
      setKey("");
      setConfirmRemove(false);
      toast.success(value ? "Gemini key updated — live within seconds" : "Custom Gemini key removed");
      void qc.invalidateQueries({ queryKey: ["ai_provider_config", "gemini"] });
      void qc.invalidateQueries({ queryKey: ["gemini-key-status"] });
    },
    onError: (e: unknown) => {
      setConfirmRemove(false);
      if (handleStepUpError(e)) return;
      toast.error(e instanceof Error ? e.message : "Save failed");
    },
  });

  const test = async () => {
    const candidate = key.trim();
    if (candidate && !candidate.startsWith("AIzaSy")) {
      toast.error(GEMINI_KEY_ERROR);
      return;
    }
    setTesting(true);
    try {
      const r = candidate
        ? await testGeminiKey({ data: { stepUpToken: token ?? undefined, api_key: candidate } })
        : await testSavedGeminiKey({ data: { stepUpToken: token ?? undefined } });
      r.ok ? toast.success("Connection OK — key is valid") : toast.error(r.detail);
    } catch (e: unknown) {
      if (!handleStepUpError(e)) {
        toast.error(e instanceof Error ? e.message : "Test failed");
      }
    } finally {
      setTesting(false);
    }
  };

  const geminiBadge = statusQ.isLoading
    ? { label: "Checking config…", tone: "neutral" as const }
    : statusQ.data?.source === "admin" || saved
      ? { label: "Configured provider · custom key", tone: "active" as const }
      : statusQ.data?.source === "env"
        ? { label: "Configured provider · default env", tone: "active" as const }
        : { label: "Not configured", tone: "warning" as const };

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">Gemini API key</div>
        <div className="flex items-center gap-2">
          <StatusPill label={geminiBadge.label} tone={geminiBadge.tone} />
          {cfgQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
      </div>
      {cfgQ.isError ? <QueryErrorBanner error={cfgQ.error} onRetry={() => void cfgQ.refetch()} /> : null}
      {statusQ.isError ? <QueryErrorBanner error={statusQ.error} onRetry={() => void statusQ.refetch()} /> : null}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <SummaryField
          label="In use"
          value={
            statusQ.data
              ? statusQ.data.source === "admin"
                ? "Custom key"
                : statusQ.data.source === "env"
                  ? "Default env key"
                  : "None"
              : "…"
          }
        />
        <SummaryField label="Custom" value={masked} muted={!saved} />
      </div>
      <div className="mt-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2">
        <span className="text-[10px] uppercase tracking-widest text-muted-foreground">Custom Gemini API key</span>
        <div className="mt-1 flex items-center gap-2">
          <Input
            type={show ? "text" : "password"}
            value={key}
            placeholder={saved ? "Enter a new key to replace (write-only)" : "AIzaSy…"}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && key.trim()) save.mutate(key.trim());
            }}
            className="h-8 font-mono text-[11px]"
          />
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Hide key" : "Show key"}
          >
            {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </Button>
          <Button
            size="sm"
            variant="hero"
            onClick={() => (key.trim() ? save.mutate(key.trim()) : toast.error("Enter a new key to save"))}
            disabled={save.isPending}
          >
            {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saved ? "Update" : "Save"}
          </Button>
        </div>
      </div>
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="outline" onClick={test} disabled={testing}>
          {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Test
          connection
        </Button>
        {saved ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirmRemove(true)}
            disabled={save.isPending}
          >
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
        Configured provider uses this custom key when set, with the default environment key kept as automatic fallback.
        Switching takes effect within ~15s and never interrupts in-flight scans. Live API reachability is not
        auto-polled; use Test connection to check manually.
      </p>

      <AdminActionConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove custom Gemini API key?"
        targetLabel={`Gemini custom key (${masked})`}
        actionDescription="Removing the custom key reverts scans to the default environment backup key (if configured)."
        confirmLabel="Remove key"
        destructive
        pending={save.isPending}
        onConfirm={() => {
          setKey("");
          save.mutate(null);
        }}
      />
    </div>
  );
}

function SummaryField({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-xl border border-border/60 bg-background/40 px-3 py-2">
      <span className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>
      <span className={cn("truncate text-right font-mono text-[11px]", muted ? "text-muted-foreground" : "text-foreground")}>
        {value}
      </span>
    </div>
  );
}

function EditableField({
  label,
  value,
  onChange,
  onSave,
  saving,
  type = "text",
  placeholder,
  adornment,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  saving?: boolean;
  type?: "text" | "password";
  placeholder?: string;
  adornment?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-background/40 px-3 py-2">
      <span className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>
      <div className="mt-1 flex items-center gap-2">
        <Input
          type={type}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSave();
          }}
          className="h-8 font-mono text-[11px]"
        />
        {adornment}
        <Button size="sm" variant="hero" onClick={onSave} disabled={saving}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
        </Button>
      </div>
    </div>
  );
}
