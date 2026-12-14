import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type AdminStepUpContextValue = {
  token: string | null;
  expiresAt: string | null;
  setStepUp: (token: string, expiresAt: string) => void;
  clearStepUp: () => void;
  handleStepUpError: (err: unknown) => boolean;
};

const DEFAULT_STEPUP_CONTEXT: AdminStepUpContextValue = {
  token: null,
  expiresAt: null,
  setStepUp: () => {},
  clearStepUp: () => {},
  handleStepUpError: () => false,
};

const AdminStepUpContext = createContext<AdminStepUpContextValue>(DEFAULT_STEPUP_CONTEXT);

export function isStepUpRequiredError(err: unknown): boolean {
  if (!err) return false;
  const msg =
    typeof err === "string"
      ? err
      : err instanceof Error
        ? err.message
        : typeof (err as { message?: unknown }).message === "string"
          ? String((err as { message: string }).message)
          : "";
  return msg.includes("ADMIN_STEPUP_REQUIRED");
}

export function AdminStepUpProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ token: string | null; expiresAt: string | null }>({
    token: null,
    expiresAt: null,
  });

  const setStepUp = useCallback((token: string, expiresAt: string) => {
    setState({ token, expiresAt });
  }, []);

  const clearStepUp = useCallback(() => {
    setState({ token: null, expiresAt: null });
  }, []);

  useEffect(() => {
    if (!state.token || !state.expiresAt) return;
    const expiryMs = Date.parse(state.expiresAt);
    if (!Number.isFinite(expiryMs)) return;
    const remaining = expiryMs - Date.now();
    if (remaining <= 0) {
      clearStepUp();
      return;
    }
    const timer = window.setTimeout(() => {
      clearStepUp();
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [state.token, state.expiresAt, clearStepUp]);

  const handleStepUpError = useCallback(
    (err: unknown): boolean => {
      if (isStepUpRequiredError(err)) {
        clearStepUp();
        return true;
      }
      return false;
    },
    [clearStepUp],
  );

  const value = useMemo<AdminStepUpContextValue>(
    () => ({
      token: state.token,
      expiresAt: state.expiresAt,
      setStepUp,
      clearStepUp,
      handleStepUpError,
    }),
    [state.token, state.expiresAt, setStepUp, clearStepUp, handleStepUpError],
  );

  return <AdminStepUpContext.Provider value={value}>{children}</AdminStepUpContext.Provider>;
}

export function useAdminStepUp(): AdminStepUpContextValue {
  return useContext(AdminStepUpContext);
}
