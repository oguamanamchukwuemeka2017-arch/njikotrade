function extractBalancedJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Strips trailing commas and escapes literal control chars inside JSON string literals. */
function repairCommonJsonSyntax(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        out += ch;
      } else if (ch === "\\") {
        escaped = true;
        out += ch;
      } else if (ch === '"') {
        inString = false;
        out += ch;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j += 1;
      if (j < text.length && (text[j] === "}" || text[j] === "]")) {
        continue; // drop trailing comma before closing bracket/brace
      }
      out += ch;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Tolerant JSON parse for LLM output (strips fences / extracts the balanced object). */
export function tryParseJson(text: string): any | null {
  if (!text || typeof text !== "string") return null;
  const cleaned = text.replace(/^\uFEFF/, "").trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidates = [
    fenceMatch?.[1]?.trim(),
    cleaned.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim(),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // fall through to balanced extraction / syntax cleanup
    }
    const balanced = extractBalancedJsonObject(candidate) ?? candidate.match(/\{[\s\S]*\}/)?.[0] ?? null;
    if (!balanced) continue;
    for (const attempt of [balanced, repairCommonJsonSyntax(balanced)]) {
      try {
        const parsed = JSON.parse(attempt);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch {
        // continue trying next candidate
      }
    }
  }
  return null;
}

