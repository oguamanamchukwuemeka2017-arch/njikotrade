import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { MessageCircle, Smartphone, X } from "lucide-react";
import { detectWebDevice, PLAY_STORE_URL, type WebDevice } from "@/lib/device";
import { openExternal, useCommunityLinks } from "@/lib/community";

const DISMISS_KEY = "nj_app_banner_dismissed_at";
const DISMISS_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Web-only bottom banner. Android browsers get a Play Store prompt; iOS and
 * desktop visitors get the community channel instead. Never shown in the app.
 */
export function AppDownloadBanner() {
  const [device, setDevice] = useState<WebDevice | null>(null);
  const { data: links } = useCommunityLinks();

  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    if (at && Date.now() - at < DISMISS_MS) return;
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches;
    if (standalone) return;
    setDevice(detectWebDevice(navigator.userAgent, navigator.maxTouchPoints));
  }, []);

  if (!device) return null;
  const whatsapp = links?.whatsapp_url?.trim();
  const isAndroid = device === "android";
  if (!isAndroid && !whatsapp) return null;

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    setDevice(null);
  };

  return (
    <div className="fixed inset-x-0 bottom-20 z-40 mx-auto w-full max-w-md px-3">
      <div className="flex items-center gap-3 rounded-2xl border border-primary/40 bg-card/95 p-3 shadow-lg backdrop-blur">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/15 text-primary">
          {isAndroid ? <Smartphone className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-bold text-foreground">
            {isAndroid ? "Get the NjikoTrade Android app" : "Join the NjikoTrade community"}
          </p>
          <p className="text-[10px] leading-snug text-muted-foreground">
            {isAndroid ? "Claim your daily free scan bonuses in the app." : "Free signals, market updates and app news."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => openExternal(isAndroid ? PLAY_STORE_URL : whatsapp!)}
          className="shrink-0 rounded-full bg-primary px-3 py-1.5 text-[11px] font-bold text-primary-foreground"
        >
          {isAndroid ? "Get app" : "Join"}
        </button>
        <button type="button" aria-label="Dismiss" onClick={dismiss} className="shrink-0 text-muted-foreground hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
