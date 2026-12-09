// Capacitor Preferences-backed storage adapter for Supabase auth on native builds.
// Passed directly as the `storage` option to createClient so session persistence
// is handled by supabase-js itself (no rehydration race on cold start).

import { Preferences } from "@capacitor/preferences";
import type { SupportedStorage } from "@supabase/supabase-js";

export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const cap = (window as any).Capacitor;
    return !!cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform() === true;
  } catch (err) {
    console.error("[auth-storage] platform detection failed, assuming web:", err);
    return false;
  }
}

export function createNativeStorage(): SupportedStorage {
  return {
    getItem: async (key: string) => {
      try {
        const { value } = await Preferences.get({ key });
        return value;
      } catch (err) {
        console.error("[auth-storage] getItem failed:", err);
        return null;
      }
    },
    setItem: async (key: string, value: string) => {
      try {
        await Preferences.set({ key, value });
      } catch (err) {
        console.error("[auth-storage] setItem failed:", err);
      }
    },
    removeItem: async (key: string) => {
      try {
        await Preferences.remove({ key });
      } catch (err) {
        console.error("[auth-storage] removeItem failed:", err);
      }
    },
  };
}
