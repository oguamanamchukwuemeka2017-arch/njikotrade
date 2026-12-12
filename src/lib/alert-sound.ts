/**
 * Distinct two-tone chime for watch reminders, generated with WebAudio
 * (no asset download, works offline). Browsers require a user gesture
 * before audio can play, so we prime/resume the context cleanly.
 */
let ctx: AudioContext | null = null;
let primed = false;

const MUTE_KEY = "njiko.alertSound.muted";
const chimedKeys = new Set<string>();

export function claimChimeKey(key: string): boolean {
  if (!key || chimedKeys.has(key)) return false;
  chimedKeys.add(key);
  return true;
}

export function hasChimedKey(key: string): boolean {
  return chimedKeys.has(key);
}

export function resetChimeKeysForTests() {
  chimedKeys.clear();
}

export function isAlertSoundMuted() {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(MUTE_KEY) === "1";
}

export function setAlertSoundMuted(muted: boolean) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
}

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as any).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) ctx = new Ctor();
  return ctx;
}

/** Call from any user gesture so later programmatic chimes are allowed. */
export function primeAlertSound() {
  const c = getCtx();
  if (!c) return;
  primed = true;
  if (c.state === "suspended") {
    void c.resume().catch(() => undefined);
  }
}

export function isAlertSoundPrimed() {
  return primed;
}

function tone(c: AudioContext, freq: number, start: number, duration: number, gainPeak: number) {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain).connect(c.destination);
  osc.start(start);
  osc.stop(start + duration + 0.05);
}

/**
 * Awaits mobile AudioContext resume before scheduling tones so waking from
 * background/suspended Safari/Chrome plays reliably without silence.
 */
export async function playWatchChime(): Promise<boolean> {
  if (isAlertSoundMuted()) return false;
  const c = getCtx();
  if (!c) return false;
  try {
    if (c.state === "suspended") {
      await c.resume();
    }
    if (c.state !== "running") return false;
    const t = c.currentTime + 0.02;
    tone(c, 880, t, 0.16, 0.25);
    tone(c, 1174.66, t + 0.16, 0.16, 0.25);
    tone(c, 1567.98, t + 0.32, 0.42, 0.22);
    return true;
  } catch {
    return false;
  }
}

/** Short haptic buzz where supported, paired with the chime. */
export function vibrateAlert() {
  if (typeof navigator === "undefined" || !("vibrate" in navigator)) return;
  try {
    navigator.vibrate?.([120, 60, 120]);
  } catch {
    /* ignore */
  }
}
