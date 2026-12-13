/**
 * Pure image validation, binary metadata stripping, and mobile preparation
 * helpers for Community trade-outcome evidence screenshots (`JPG`, `PNG`, `WebP`).
 *
 * Strictly inspects actual magic bytes, validates container structure and pixel
 * dimensions, and strips EXIF/IPTC/XMP/comment metadata chunks on the server
 * before storing anything in private Supabase Storage.
 */

export const EVIDENCE_ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp"] as const;
export type EvidenceMimeType = (typeof EVIDENCE_ALLOWED_MIME)[number];
export type EvidenceExt = "jpg" | "png" | "webp";

export const MAX_EVIDENCE_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB stored cap
export const MAX_EVIDENCE_CLIENT_INPUT_BYTES = 15 * 1024 * 1024; // 15 MB pre-compression raw file cap
export const MIN_EVIDENCE_DIMENSION = 64;
export const MAX_EVIDENCE_DIMENSION = 8192;
const CLIENT_MAX_EDGE = 1600;

export type SanitizedEvidenceResult =
  | {
      ok: true;
      bytes: Uint8Array;
      mime: EvidenceMimeType;
      ext: EvidenceExt;
      width: number;
      height: number;
      metadataStripped: boolean;
    }
  | {
      ok: false;
      reason: string;
    };

export type PreparedClientEvidence = {
  base64: string;
  mime: EvidenceMimeType;
  ext: EvidenceExt;
  width: number;
  height: number;
  sizeBytes: number;
  previewUrl: string;
};

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] +
    (bytes[offset + 1] << 8) +
    (bytes[offset + 2] << 16) +
    ((bytes[offset + 3] << 24) >>> 0)
  );
}

function writeUint32LE(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function asciiTag(bytes: Uint8Array, offset: number, length = 4): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

function validDimensions(width: number, height: number): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= MIN_EVIDENCE_DIMENSION &&
    height >= MIN_EVIDENCE_DIMENSION &&
    width <= MAX_EVIDENCE_DIMENSION &&
    height <= MAX_EVIDENCE_DIMENSION
  );
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Keep only image rendering chunks; strip all text/EXIF/XMP/time/location metadata chunks.
const PNG_SAFE_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "sBIT",
  "pHYs",
  "bKGD",
]);

function stripAndValidatePng(bytes: Uint8Array): SanitizedEvidenceResult {
  if (bytes.length < 33) return { ok: false, reason: "Invalid or truncated PNG image." };
  for (let i = 0; i < PNG_SIG.length; i += 1) {
    if (bytes[i] !== PNG_SIG[i]) return { ok: false, reason: "Invalid PNG signature." };
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  let stripped = false;
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const chunkTotal = 12 + length;
    if (offset + chunkTotal > bytes.length) {
      return { ok: false, reason: "Corrupted or truncated PNG chunk." };
    }
    const type = asciiTag(bytes, offset + 4, 4);
    if (!sawIhdr) {
      if (type !== "IHDR" || length < 13) {
        return { ok: false, reason: "PNG image is missing a valid header." };
      }
      width = readUint32BE(bytes, offset + 8);
      height = readUint32BE(bytes, offset + 12);
      sawIhdr = true;
    }
    if (type === "IDAT") sawIdat = true;

    if (PNG_SAFE_CHUNKS.has(type)) {
      kept.push(bytes.subarray(offset, offset + chunkTotal));
    } else {
      stripped = true;
    }

    offset += chunkTotal;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIdat || !sawIend) {
    return { ok: false, reason: "Incomplete PNG image." };
  }
  if (!validDimensions(width, height)) {
    return {
      ok: false,
      reason: `Screenshot dimensions must be between ${MIN_EVIDENCE_DIMENSION}px and ${MAX_EVIDENCE_DIMENSION}px.`,
    };
  }

  return {
    ok: true,
    bytes: stripped ? concatBytes(kept) : bytes.subarray(0, offset),
    mime: "image/png",
    ext: "png",
    width,
    height,
    metadataStripped: stripped,
  };
}

function isJpegSofMarker(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

function stripAndValidateJpeg(bytes: Uint8Array): SanitizedEvidenceResult {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { ok: false, reason: "Invalid JPEG image." };
  }

  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let width = 0;
  let height = 0;
  let sawSof = false;
  let sawSos = false;
  let stripped = false;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      return { ok: false, reason: "Invalid JPEG marker framing." };
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;

    if (marker === 0x00) continue;
    // EOI
    if (marker === 0xd9) {
      kept.push(new Uint8Array([0xff, 0xd9]));
      break;
    }
    // RST0..RST7 or TEM (standalone markers with no length field)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      kept.push(new Uint8Array([0xff, marker]));
      continue;
    }

    if (offset + 2 > bytes.length) {
      return { ok: false, reason: "Corrupted JPEG segment length." };
    }
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) {
      return { ok: false, reason: "Truncated JPEG segment." };
    }

    if (isJpegSofMarker(marker)) {
      if (segLen < 7) return { ok: false, reason: "Invalid JPEG frame header." };
      height = readUint16BE(bytes, offset + 3);
      width = readUint16BE(bytes, offset + 5);
      sawSof = true;
    }

    const segmentWithMarker = concatBytes([
      new Uint8Array([0xff, marker]),
      bytes.subarray(offset, offset + segLen),
    ]);
    offset += segLen;

    // Strip APP1..APP15 (EXIF/XMP/IPTC/GPS) and COM (0xFE) comments. Retain APP0 (JFIF).
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
      stripped = true;
      continue;
    }

    kept.push(segmentWithMarker);

    // After SOS, entropy-coded image stream runs directly to EOI (0xFFD9).
    if (marker === 0xda) {
      sawSos = true;
      kept.push(bytes.subarray(offset));
      break;
    }
  }

  if (!sawSof || !sawSos) {
    return { ok: false, reason: "Incomplete JPEG image data." };
  }
  if (!validDimensions(width, height)) {
    return {
      ok: false,
      reason: `Screenshot dimensions must be between ${MIN_EVIDENCE_DIMENSION}px and ${MAX_EVIDENCE_DIMENSION}px.`,
    };
  }

  return {
    ok: true,
    bytes: stripped ? concatBytes(kept) : bytes,
    mime: "image/jpeg",
    ext: "jpg",
    width,
    height,
    metadataStripped: stripped,
  };
}

function stripAndValidateWebp(bytes: Uint8Array): SanitizedEvidenceResult {
  if (
    bytes.length < 20 ||
    asciiTag(bytes, 0, 4) !== "RIFF" ||
    asciiTag(bytes, 8, 4) !== "WEBP"
  ) {
    return { ok: false, reason: "Invalid WebP image." };
  }

  const riffPayloadSize = readUint32LE(bytes, 4);
  const declaredTotal = riffPayloadSize + 8;
  const maxEnd = Math.min(bytes.length, declaredTotal);
  if (declaredTotal > bytes.length + 1) {
    return { ok: false, reason: "Truncated WebP container." };
  }

  let offset = 12;
  let width = 0;
  let height = 0;
  let sawImageFrame = false;
  let stripped = false;
  const keptChunks: Uint8Array[] = [];

  while (offset + 8 <= maxEnd) {
    const fourcc = asciiTag(bytes, offset, 4);
    const size = readUint32LE(bytes, offset + 4);
    const padded = size + (size % 2);
    const dataStart = offset + 8;
    const nextOffset = dataStart + padded;
    if (dataStart + size > bytes.length || nextOffset > bytes.length + 1) {
      return { ok: false, reason: "Corrupted WebP chunk." };
    }

    if (fourcc === "VP8X" && size >= 10) {
      width = readUint24LE(bytes, dataStart + 4) + 1;
      height = readUint24LE(bytes, dataStart + 7) + 1;
      const chunkCopy = new Uint8Array(bytes.subarray(offset, Math.min(bytes.length, nextOffset)));
      // Clear EXIF (0x08) and XMP (0x04) metadata flags in VP8X header byte 0.
      if ((chunkCopy[8] & 0x0c) !== 0) {
        chunkCopy[8] &= ~0x0c;
        stripped = true;
      }
      keptChunks.push(chunkCopy);
    } else if (fourcc === "VP8 " && size >= 10) {
      if (bytes[dataStart + 3] === 0x9d && bytes[dataStart + 4] === 0x01 && bytes[dataStart + 5] === 0x2a) {
        width = readUint16LE(bytes, dataStart + 6) & 0x3fff;
        height = readUint16LE(bytes, dataStart + 8) & 0x3fff;
      }
      sawImageFrame = true;
      keptChunks.push(bytes.subarray(offset, Math.min(bytes.length, nextOffset)));
    } else if (fourcc === "VP8L" && size >= 5 && bytes[dataStart] === 0x2f) {
      const b0 = bytes[dataStart + 1];
      const b1 = bytes[dataStart + 2];
      const b2 = bytes[dataStart + 3];
      const b3 = bytes[dataStart + 4];
      const packed = b0 | (b1 << 8) | (b2 << 16) | ((b3 << 24) >>> 0);
      width = (packed & 0x3fff) + 1;
      height = ((packed >>> 14) & 0x3fff) + 1;
      sawImageFrame = true;
      keptChunks.push(bytes.subarray(offset, Math.min(bytes.length, nextOffset)));
    } else if (fourcc === "EXIF" || fourcc === "XMP ") {
      stripped = true;
    } else {
      if (fourcc === "ANMF") sawImageFrame = true;
      keptChunks.push(bytes.subarray(offset, Math.min(bytes.length, nextOffset)));
    }

    offset = nextOffset;
  }

  if (!sawImageFrame) {
    return { ok: false, reason: "Incomplete WebP image." };
  }
  if (!validDimensions(width, height)) {
    return {
      ok: false,
      reason: `Screenshot dimensions must be between ${MIN_EVIDENCE_DIMENSION}px and ${MAX_EVIDENCE_DIMENSION}px.`,
    };
  }

  if (!stripped) {
    return {
      ok: true,
      bytes: bytes.subarray(0, Math.min(bytes.length, offset)),
      mime: "image/webp",
      ext: "webp",
      width,
      height,
      metadataStripped: false,
    };
  }

  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 12), 0);
  const body = concatBytes(keptChunks);
  writeUint32LE(header, 4, body.length + 4);

  return {
    ok: true,
    bytes: concatBytes([header, body]),
    mime: "image/webp",
    ext: "webp",
    width,
    height,
    metadataStripped: true,
  };
}

/**
 * Validates raw uploaded image bytes strictly by magic bytes + container structure,
 * rejects oversized or spoofed inputs, and strips EXIF/XMP/IPTC/text metadata.
 */
export function sanitizeAndValidateEvidenceBytes(
  rawBytes: Uint8Array,
  declaredMime?: string | null,
): SanitizedEvidenceResult {
  if (!rawBytes || rawBytes.length === 0) {
    return { ok: false, reason: "Screenshot file is empty." };
  }
  if (rawBytes.length > MAX_EVIDENCE_UPLOAD_BYTES) {
    return { ok: false, reason: "Screenshot exceeds the 5 MB limit." };
  }

  if (
    declaredMime &&
    declaredMime.trim() &&
    !(EVIDENCE_ALLOWED_MIME as readonly string[]).includes(declaredMime.trim().toLowerCase()) &&
    declaredMime.trim().toLowerCase() !== "image/jpg"
  ) {
    return { ok: false, reason: "Only JPG, PNG, and WebP screenshots are supported." };
  }

  // Detect format strictly from magic bytes.
  if (rawBytes.length >= 8 && PNG_SIG.every((b, idx) => rawBytes[idx] === b)) {
    return stripAndValidatePng(rawBytes);
  }
  if (rawBytes.length >= 3 && rawBytes[0] === 0xff && rawBytes[1] === 0xd8 && rawBytes[2] === 0xff) {
    return stripAndValidateJpeg(rawBytes);
  }
  if (
    rawBytes.length >= 12 &&
    asciiTag(rawBytes, 0, 4) === "RIFF" &&
    asciiTag(rawBytes, 8, 4) === "WEBP"
  ) {
    return stripAndValidateWebp(rawBytes);
  }

  return { ok: false, reason: "Unsupported file contents. Please upload a valid JPG, PNG, or WebP screenshot." };
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function decodeBase64ToBytes(base64: string): Uint8Array | null {
  const clean = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null;
  try {
    const binary = atob(clean);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Browser-side evidence image optimization: preserves chart legibility on mobile
 * screens, strips EXIF/XMP metadata via canvas re-encoding when resizing or normalizing,
 * and rejects unsupported or oversized files early with a helpful error.
 */
export async function prepareOutcomeEvidenceFile(file: File): Promise<PreparedClientEvidence> {
  const nameLower = file.name.toLowerCase();
  const mimeLower = (file.type || "").toLowerCase();
  const looksAllowedMime =
    mimeLower === "image/jpeg" ||
    mimeLower === "image/jpg" ||
    mimeLower === "image/png" ||
    mimeLower === "image/webp" ||
    (mimeLower === "" && /\.(jpg|jpeg|png|webp)$/.test(nameLower));

  if (!looksAllowedMime) {
    throw new Error("Only JPG, PNG, and WebP screenshots are supported.");
  }
  if (file.size <= 0) {
    throw new Error("Selected screenshot file is empty.");
  }
  if (file.size > MAX_EVIDENCE_CLIENT_INPUT_BYTES) {
    throw new Error("Screenshot file is too large (max 15 MB before optimization).");
  }

  const rawBytes = new Uint8Array(await file.arrayBuffer());
  const validated = sanitizeAndValidateEvidenceBytes(rawBytes, mimeLower === "image/jpg" ? "image/jpeg" : mimeLower || null);
  if (!validated.ok) {
    throw new Error(validated.reason);
  }

  // If image fits within 1600px AND <= 1.2 MB AND we don't need resizing, we still keep
  // the metadata-stripped bytes cleanly!
  const needsResize =
    Math.max(validated.width, validated.height) > CLIENT_MAX_EDGE ||
    validated.bytes.length > 1_200_000;

  let finalBytes = validated.bytes;
  let finalMime: EvidenceMimeType = validated.mime;
  let finalExt: EvidenceExt = validated.ext;
  let finalWidth = validated.width;
  let finalHeight = validated.height;

  if (needsResize && typeof document !== "undefined" && typeof Image !== "undefined") {
    const srcBlob = new Blob([validated.bytes as BlobPart], { type: validated.mime });
    const srcUrl = URL.createObjectURL(srcBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Could not decode the screenshot image."));
        el.src = srcUrl;
      });
      const scale = Math.min(1, CLIENT_MAX_EDGE / Math.max(img.width, img.height));
      const targetW = Math.max(MIN_EVIDENCE_DIMENSION, Math.round(img.width * scale));
      const targetH = Math.max(MIN_EVIDENCE_DIMENSION, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const outputMime: EvidenceMimeType =
          validated.mime === "image/webp" ? "image/webp" : "image/jpeg";
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, outputMime, 0.88),
        );
        if (blob && blob.size > 0 && blob.size <= MAX_EVIDENCE_UPLOAD_BYTES) {
          const reBytes = new Uint8Array(await blob.arrayBuffer());
          const reValidated = sanitizeAndValidateEvidenceBytes(reBytes, outputMime);
          if (reValidated.ok) {
            finalBytes = reValidated.bytes;
            finalMime = reValidated.mime;
            finalExt = reValidated.ext;
            finalWidth = reValidated.width;
            finalHeight = reValidated.height;
          }
        }
      }
    } finally {
      URL.revokeObjectURL(srcUrl);
    }
  }

  if (finalBytes.length > MAX_EVIDENCE_UPLOAD_BYTES) {
    throw new Error("Screenshot is still larger than 5 MB after optimization. Please crop or use a smaller image.");
  }

  const previewUrl =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(new Blob([finalBytes as BlobPart], { type: finalMime }))
      : `data:${finalMime};base64,${encodeBytesToBase64(finalBytes)}`;

  return {
    base64: encodeBytesToBase64(finalBytes),
    mime: finalMime,
    ext: finalExt,
    width: finalWidth,
    height: finalHeight,
    sizeBytes: finalBytes.length,
    previewUrl,
  };
}
