import { supabase } from "@/integrations/supabase/client";

export const CHART_BUCKET = "chart-uploads";

/** Signed URLs are cached in-memory so repeat downloads/shares don't re-sign. */
const signedCache = new Map<string, { url: string; expires: number }>();

function base64ToBlob(base64: string, mime: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * Uploads a prepared chart screenshot to storage and returns its object path.
 * Path is namespaced by user id so the storage policies can scope writes.
 */
export async function uploadChartImage(
  userId: string,
  base64: string,
  mime: string,
): Promise<string | null> {
  try {
    const ext = (mime.split("/")[1] || "png").replace("jpeg", "jpg");
    const path = `${userId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await supabase.storage
      .from(CHART_BUCKET)
      .upload(path, base64ToBlob(base64, mime), { contentType: mime, cacheControl: "31536000", upsert: false });
    if (error) throw error;
    return path;
  } catch (err) {
    console.error("chart upload failed", err);
    return null;
  }
}

/** Resolves a stored chart reference (object path or legacy absolute URL) to a fetchable URL. */
export async function resolveChartUrl(ref?: string | null): Promise<string | null> {
  if (!ref) return null;
  if (/^https?:\/\//i.test(ref)) return ref;
  const hit = signedCache.get(ref);
  if (hit && hit.expires > Date.now() + 30_000) return hit.url;
  const { data, error } = await supabase.storage.from(CHART_BUCKET).createSignedUrl(ref, 3600);
  if (error || !data?.signedUrl) return null;
  signedCache.set(ref, { url: data.signedUrl, expires: Date.now() + 3600_000 });
  return data.signedUrl;
}
