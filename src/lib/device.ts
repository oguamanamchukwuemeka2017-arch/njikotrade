import { Preferences } from "@capacitor/preferences";
import { isNativeApp } from "@/integrations/supabase/nativeStorage";

const INSTALL_ID_KEY = "njiko_device_install_id";

/**
 * Coarse device identity used to limit the 3-free-scan onboarding trial to one
 * eligible account per device across account switching and normal app restarts.
 *
 * Known limitations (best-effort deterrence, not hardware attestation):
 * - Web browsers do not expose a hardware serial number: clearing all site data,
 *   switching browsers (e.g. Chrome vs Firefox), or using an anti-fingerprinting
 *   extension can produce a different browser fingerprint and clear localStorage.
 * - On Capacitor Android, `@capacitor/preferences` persists `installId` across
 *   account switching, WebView updates, and app restarts, though uninstalling and
 *   reinstalling the app clears app-private storage (falling back to WebView signals).
 */
async function sha256Hex(input: string) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateInstallId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `dev_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `dev_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Reads or creates a stable per-install identifier stored outside auth session
 * keys so signing out or switching accounts on the same phone/browser keeps the
 * same device anchor across restarts.
 */
export async function getOrCreateInstallId(): Promise<string | null> {
  if (typeof window === "undefined") return null;

  if (isNativeApp()) {
    try {
      const { value } = await Preferences.get({ key: INSTALL_ID_KEY });
      if (value && value.length >= 16) {
        try {
          window.localStorage.setItem(INSTALL_ID_KEY, value);
        } catch {
          /* ignore */
        }
        return value;
      }
    } catch {
      /* fall through to localStorage / generate */
    }
  }

  let existing: string | null = null;
  try {
    const raw = window.localStorage.getItem(INSTALL_ID_KEY);
    if (raw && raw.length >= 16) existing = raw;
  } catch {
    /* ignore */
  }

  const installId = existing ?? generateInstallId();
  try {
    window.localStorage.setItem(INSTALL_ID_KEY, installId);
  } catch {
    /* ignore */
  }
  if (isNativeApp()) {
    try {
      await Preferences.set({ key: INSTALL_ID_KEY, value: installId });
    } catch {
      /* ignore */
    }
  }
  return installId;
}

function canvasSignature() {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 220;
    canvas.height = 40;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "nocanvas";
    ctx.textBaseline = "top";
    ctx.font = "14px 'Arial'";
    ctx.fillStyle = "#0f0";
    ctx.fillRect(0, 0, 220, 40);
    ctx.fillStyle = "#069";
    ctx.fillText("njikotrade-device-\u2713", 2, 12);
    return canvas.toDataURL().slice(-96);
  } catch {
    return "nocanvas";
  }
}

function webglSignature() {
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl") ??
      canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    if (!gl) return "nowebgl";
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const vendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : String(gl.getParameter(gl.VENDOR));
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    const version = String(gl.getParameter(gl.VERSION));
    const exts = (gl.getSupportedExtensions() ?? []).join(",");
    return [vendor, renderer, version, exts].join("~");
  } catch {
    return "nowebgl";
  }
}

function baseParts() {
  const nav = navigator as Navigator & { deviceMemory?: number };
  return [
    navigator.userAgent,
    navigator.language,
    (navigator.languages ?? []).join(","),
    String(navigator.hardwareConcurrency ?? 0),
    String(nav.deviceMemory ?? 0),
    `${screen.width}x${screen.height}x${screen.colorDepth}`,
    String(new Date().getTimezoneOffset()),
    Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
    String(window.devicePixelRatio ?? 1),
    canvasSignature(),
  ];
}

export type DeviceFingerprint = {
  fingerprint: string;
  legacy: string;
  installId?: string;
};

/**
 * Computes the deterministic device fingerprint, previous-generation canvas hash,
 * and persistent app-install ID so account switching on the same device is tracked.
 */
export async function computeDeviceFingerprint(): Promise<DeviceFingerprint | null> {
  if (typeof window === "undefined" || !crypto?.subtle) return null;
  const parts = baseParts();
  const [legacy, fingerprint, installId] = await Promise.all([
    sha256Hex(parts.join("|")),
    sha256Hex([...parts, webglSignature()].join("|")),
    getOrCreateInstallId(),
  ]);
  return { fingerprint, legacy, ...(installId ? { installId } : {}) };
}

export async function getDeviceFingerprint(): Promise<string | null> {
  return (await computeDeviceFingerprint())?.fingerprint ?? null;
}

export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.njikotrade.app";

export type WebDevice = "android" | "ios" | "desktop";

/** Classifies a browser user-agent. Only "android" sees the Play Store prompt. */
export function detectWebDevice(ua: string, maxTouchPoints = 0): WebDevice {
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && maxTouchPoints > 1)) return "ios";
  return "desktop";
}
