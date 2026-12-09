/**
 * Stable-per-device fingerprint used to make sure the welcome bonus can only
 * be claimed once from a physical phone/browser, no matter how many accounts
 * are created. It is a coarse hash — it is not used for tracking or ads.
 *
 * It is recomputed from hardware/canvas/WebGL signals on every call and is
 * never cached in localStorage: clearing site data or using a private window
 * produces the exact same hash, and the database is the only source of truth
 * for whether the device already claimed.
 */
async function sha256Hex(input: string) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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

export type DeviceFingerprint = { fingerprint: string; legacy: string };

/**
 * Computes the current device fingerprint plus the previous-generation hash
 * (canvas only, no WebGL) so devices that already claimed under the old
 * algorithm are still recognised server-side.
 */
export async function computeDeviceFingerprint(): Promise<DeviceFingerprint | null> {
  if (typeof window === "undefined" || !crypto?.subtle) return null;
  const parts = baseParts();
  const legacy = await sha256Hex(parts.join("|"));
  const fingerprint = await sha256Hex([...parts, webglSignature()].join("|"));
  return { fingerprint, legacy };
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
