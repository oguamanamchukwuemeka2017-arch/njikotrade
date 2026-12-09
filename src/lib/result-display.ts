/** Presentation-only guards; never mutate scan data or sizing inputs. */
export function hasResultValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const text = value.trim();
    return !!text && !/^(null|undefined|nan|—)$/i.test(text) && !(Number.isFinite(Number(text)) && Number(text) === 0);
  }
  return false;
}

export function resultValue(value: unknown): string {
  return hasResultValue(value) ? String(value).trim() : "—";
}

export function resultNumber(value: unknown): number | null {
  if (!hasResultValue(value) || !["number", "string"].includes(typeof value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function resultRewardRatio(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? `1:${value.toFixed(2)}` : "—";
}

export function showPendingResult(verdict: unknown): boolean {
  return !/^(WAIT|CONDITIONAL)$/i.test(String(verdict ?? "").trim());
}