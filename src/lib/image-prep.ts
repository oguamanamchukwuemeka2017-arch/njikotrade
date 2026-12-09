/**
 * Client-side chart image prep.
 *
 * Chart screenshots off phones/MT4 are often 3-8MB and 3000px+ wide. Uploading
 * them raw makes every scan slower twice over: a big multipart body to the
 * server function, then a big base64 payload to the vision model (more image
 * tokens = more latency). Downscaling to ~1400px keeps every printed label on
 * the chart legible while cutting the payload by an order of magnitude.
 */
export const MAX_EDGE = 1600;
export const JPEG_QUALITY = 0.8;

export type PreparedImage = { base64: string; mime: string };

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function splitDataUrl(dataUrl: string, fallbackMime: string): PreparedImage {
  const [meta, base64] = dataUrl.split(",");
  const mime = /data:(.*?);base64/.exec(meta)?.[1] ?? fallbackMime;
  return { base64, mime };
}

/** Reads a File and, when it's oversized, downscales it before upload. */
export async function prepareChartImage(file: File): Promise<PreparedImage> {
  const dataUrl = await readAsDataUrl(file);
  const original = splitDataUrl(dataUrl, file.type || "image/png");
  if (typeof document === "undefined") return original;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("decode_failed"));
      el.src = dataUrl;
    });

    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    // Small images already upload fast — don't re-encode and lose text sharpness.
    if (longest <= MAX_EDGE && file.size <= 900_000) return original;

    const scale = longest > MAX_EDGE ? MAX_EDGE / longest : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const out = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    const prepared = splitDataUrl(out, "image/jpeg");
    // Guard against pathological cases where re-encoding grows the payload.
    return prepared.base64.length < original.base64.length ? prepared : original;
  } catch {
    return original;
  }
}
