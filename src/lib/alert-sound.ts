/**
 * Distinct two-tone chime for watch reminders, generated with WebAudio
 * (no asset download, works offline). Browsers require a user gesture
 * before audio can play, so we prime the context on first interaction.
 */
let ctx: AudioContext | null = null;
let primed = false;

const MUTE_KEY = "njiko.alertSound.muted";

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
  if (primed) return;
  const c = getCtx();
  if (!c) return;
  primed = true;
  if (c.state === "suspended") void c.resume();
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

/** Rising 3-note "ping-ping-pong" — distinct from generic OS notifications. */
export function playWatchChime() {
  if (isAlertSoundMuted()) return;
  const c = getCtx();
  if (!c) return;
  if (c.state === "suspended") void c.resume();
  const t = c.currentTime + 0.02;
  tone(c, 880, t, 0.16, 0.25);
  tone(c, 1174.66, t + 0.16, 0.16, 0.25);
  tone(c, 1567.98, t + 0.32, 0.42, 0.22);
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
