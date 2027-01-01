import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import {
  captureAuthCallbackFlowFromLocation,
  hasPendingEmailConfirmation,
  hasPendingOAuthRegistration,
  isGenuineConfirmedEmailSignupUser,
  isGenuineNewOAuthSignupUser,
  trackMetaCompleteRegistration,
  trackMetaPageView,
  useMarketingConsent,
} from "@/lib/meta-pixel";
import { AuthProvider, useSession } from "@/lib/session";
import { useAcquisitionAttribution } from "@/lib/attribution";
import { MetaConsentBanner } from "@/components/MetaConsentBanner";
import { initAdMob } from "@/lib/admob-init";
import { installNativeOAuthListener } from "@/lib/native-oauth";
import { supabase } from "@/integrations/supabase/client";
import { trackOnce } from "@/lib/track";
import { peekPendingDeletionOAuthReturnTarget } from "@/lib/account-deletion-reauth";
import {
  deactivateCurrentNativePushDevice,
  initializeNativePushListeners,
  precreateAndroidChannelsOnBoot,
} from "@/lib/native-push";
import {
  parseNotificationDestination,
  type ParsedNotificationDestination,
} from "@/lib/notification-links";
import { Toaster } from "@/components/ui/sonner";
import { AppDownloadBanner } from "@/components/AppDownloadBanner";
import { RewardedAdModal } from "@/components/RewardedAdModal";
import { TopUpSheet } from "@/components/TopUpSheet";
// Side-effect import: re-points /api and /_serverFn calls at the live backend
// inside the Capacitor webview (no-op on web/SSR).
import "@/lib/api-base";

import appCss from "../styles.css?url";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  console.error(error);
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "NjikoTrade - AI Trading Analytics by Joshua Oguamanam" },
      {
        name: "description",
        content:
          "NjikoTrade is an educational trade-journaling and AI analytics platform created by Joshua Oguamanam under Njiko Technologies Limited.",
      },
      { name: "author", content: "Joshua Oguamanam" },
      { name: "publisher", content: "Njiko Technologies Limited" },
      { property: "og:title", content: "NjikoTrade - AI Trading Analytics by Joshua Oguamanam" },
      {
        property: "og:description",
        content:
          "NjikoTrade is an educational trade-journaling and AI analytics platform created by Joshua Oguamanam under Njiko Technologies Limited.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "theme-color", content: "#00FF88" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "NjikoTrade" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", href: "/favicon.png", type: "image/png" },
      { rel: "apple-touch-icon", href: "/icon-192.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function AcquisitionAttributionTracker() {
  useAcquisitionAttribution();
  return null;
}

function NativePushLifecycleManager() {
  const session = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const routerRef = useRef(router);
  routerRef.current = router;
  const uid = session?.user?.id ?? null;
  const hadSessionRef = useRef(false);

  useEffect(() => {
    if (!uid) return;
    hadSessionRef.current = true;
    let cleanupFn = () => {};
    let cancelled = false;

    const navigateToDestination = (dest: ParsedNotificationDestination) => {
      void routerRef.current.navigate({
        to: dest.to as never,
        ...(dest.search ? { search: dest.search as never } : {}),
        ...(dest.hash ? { hash: dest.hash } : {}),
      });
    };

    void initializeNativePushListeners({
      userId: uid,
      requestIfPrompt: true,
      onNavigate: navigateToDestination,
      onForegroundMessage: (msg) => {
        const dest = msg.url ? parseNotificationDestination(msg.url) : null;
        const currentPath = routerRef.current.state?.location?.pathname ?? "";
        if (dest?.to.startsWith("/messages")) {
          void qc.invalidateQueries({ queryKey: ["dm", uid] });
        }
        // Avoid toast interruption when the user is already viewing the exact DM conversation.
        if (dest && dest.to.startsWith("/messages/") && currentPath === dest.to) {
          return;
        }
        toast(msg.title, {
          description: msg.body,
          action: dest
            ? {
                label: "Open",
                onClick: () => {
                  navigateToDestination(dest);
                },
              }
            : undefined,
        });
      },
      onError: (reason) => {
        console.warn("[native-push]", reason);
      },
    }).then((res) => {
      if (cancelled) {
        res.cleanup();
      } else {
        cleanupFn = res.cleanup;
      }
    });

    return () => {
      cancelled = true;
      cleanupFn();
    };
  }, [uid, qc]);

  // Ensure token cleanup runs if a signed-in user logs out and session clears.
  useEffect(() => {
    if (uid || !hadSessionRef.current) return;
    hadSessionRef.current = false;
    void deactivateCurrentNativePushDevice();
  }, [uid]);

  return null;
}

function MetaPixelRouterTracker() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { consent } = useMarketingConsent();
  const session = useSession();

  useEffect(() => {
    captureAuthCallbackFlowFromLocation();
  }, [pathname]);

  useEffect(() => {
    if (consent !== "granted") return;
    trackMetaPageView(pathname);
  }, [consent, pathname, session?.user?.id]);

  useEffect(() => {
    const user = session?.user;
    if (!user?.id) return;
    if (hasPendingOAuthRegistration(user.id) && isGenuineNewOAuthSignupUser(user)) {
      trackOnce(user.id, "registration_completed", "oauth", { registration_method: "google" });
    } else if (hasPendingEmailConfirmation() && isGenuineConfirmedEmailSignupUser(user)) {
      trackOnce(user.id, "registration_completed", "email", { registration_method: "email" });
    }

    if (consent !== "granted") return;
    // Require genuine signup-flow evidence (OAuth callback or email confirmation callback + timestamps),
    // never ordinary sign-in, password reset, token refresh, or account age alone.
    if (hasPendingOAuthRegistration(user.id) && isGenuineNewOAuthSignupUser(user)) {
      trackMetaCompleteRegistration({ userId: user.id, method: "oauth" });
      return;
    }
    if (hasPendingEmailConfirmation() && isGenuineConfirmedEmailSignupUser(user)) {
      trackMetaCompleteRegistration({ userId: user.id, method: "email" });
    }
  }, [consent, session?.user, pathname]);

  return null;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  useEffect(() => {
    initAdMob();
    void precreateAndroidChannelsOnBoot();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    const onSwMessage = (ev: MessageEvent) => {
      const payload = ev.data as { type?: string; url?: string } | null | undefined;
      if (payload?.type !== "NJIKO_NAVIGATE" || typeof payload.url !== "string") return;
      const dest = parseNotificationDestination(payload.url);
      if (!dest) return;
      void router.navigate({
        to: dest.to as never,
        ...(dest.search ? { search: dest.search as never } : {}),
        ...(dest.hash ? { hash: dest.hash } : {}),
      });
    };
    navigator.serviceWorker.addEventListener("message", onSwMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onSwMessage);
  }, [router]);

  useEffect(() => {
    return installNativeOAuthListener({
      onSuccess: (info) => {
        if (info?.userId) {
          void supabase.auth.getSession().then(({ data }) => {
            if (data.session?.user && isGenuineNewOAuthSignupUser(data.session.user)) {
              trackOnce(info.userId, "registration_completed", "native_oauth", {
                registration_method: "google_native",
              });
            }
          });
        }
        const deletionReturn = peekPendingDeletionOAuthReturnTarget(info?.userId);
        if (deletionReturn) {
          toast.info("Returning to account deletion check");
          void router.navigate({
            to: deletionReturn.to,
            search: deletionReturn.search as never,
            replace: true,
          });
        } else {
          toast.success("Signed in with Google");
          void router.navigate({ to: "/", replace: true });
        }
        void router.invalidate();
      },
      onError: (error) => {
        toast.error("Google sign-in failed", { description: error.message });
      },
    });
  }, [router]);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AcquisitionAttributionTracker />
        <NativePushLifecycleManager />
        <MetaPixelRouterTracker />
        {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
        <Outlet />
        <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 mx-auto flex w-full max-w-md flex-col gap-2 px-3">
          <MetaConsentBanner />
          <AppDownloadBanner />
        </div>
        <Toaster position="top-center" richColors closeButton />
        <RewardedAdModal />
        <TopUpSheet />
      </AuthProvider>
    </QueryClientProvider>
  );
}
