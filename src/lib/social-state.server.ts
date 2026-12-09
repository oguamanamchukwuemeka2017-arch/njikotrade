/**
 * Signed, short-lived state token for the YouTube OAuth round-trip. It carries
 * the claiming user and their device fingerprint so the callback can award the
 * credit without trusting anything the browser sends back.
 */
type StatePayload = {
  uid: string;
  fp: string;
  legacy?: string;
  exp: number;
};

function b64url(bytes: Uint8Array) {
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function sign(data: string) {
  const secret = process.env["SOCIAL_TASK_STATE_SECRET"] ?? "";
  if (!secret) throw new Error("SOCIAL_TASK_STATE_SECRET is not configured");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return b64url(new Uint8Array(sig));
}

export async function encodeState(payload: StatePayload) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${body}.${await sign(body)}`;
}

export async function decodeState(state: string): Promise<StatePayload | null> {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  if ((await sign(body)) !== sig) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body))) as StatePayload;
    if (!payload.uid || !payload.fp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
