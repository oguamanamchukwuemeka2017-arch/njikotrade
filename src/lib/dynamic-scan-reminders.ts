/**
 * Pure Phase 6B-1 dynamic scan reminder parser.
 *
 * Parses `check_back` and `setup_expiry` reminder timestamps strictly from
 * explicit durations, future zoned clock times, or valid ISO-8601 timestamps
 * emitted by the existing AI scan output. Never falls back to hardcoded
 * timeframe tables or invents durations when none are supplied.
 */

export type DynamicReminderKind = "check_back" | "setup_expiry";

export type ParsedScanReminder = {
  kind: DynamicReminderKind;
  remindAt: Date;
  remindAtIso: string;
  sourceField: string;
  sourceText: string;
  /** Target display timezone (resolved IANA when configured, else source/UTC). */
  timeZone: string;
  resolution: "iso" | "clock" | "duration";
  durationMinutes: number;
};

export type ParsedDynamicScanReminders = {
  userTimeZone: string | null;
  check_back: ParsedScanReminder | null;
  setup_expiry: ParsedScanReminder | null;
};

export type ParseReminderOptions = {
  scannedAt: string | number | Date;
  userTimeZone?: string | null;
};

const MAX_DURATION_MINUTES = 30 * 24 * 60;

/**
 * Legacy short codes supported by Settings -> Timezone.
 * Fixed-offset abbreviations are preserved only as fixed offsets when parsing
 * text tokens; "WAT" always maps to canonical "Africa/Lagos".
 */
const LEGACY_USER_TIMEZONES: Record<string, string> = {
  WAT: "Africa/Lagos",
};

const FIXED_ABBR_MINUTES: Record<string, number> = {
  UTC: 0,
  GMT: 0,
  Z: 0,
  WAT: 60,
  BST: 60,
  CET: 60,
  CEST: 120,
  EET: 120,
  EEST: 180,
  SAST: 120,
  CAT: 120,
  EAT: 180,
  IST: 330,
  JST: 540,
  AEST: 600,
  AEDT: 660,
  EST: -300,
  EDT: -240,
  CST: -360,
  CDT: -300,
  PST: -480,
  PDT: -420,
};

const ianaCache = new Map<string, boolean>();

function isValidIanaZone(zone: string): boolean {
  const cached = ianaCache.get(zone);
  if (cached !== undefined) return cached;
  let valid = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date(0));
    valid = true;
  } catch {
    valid = false;
  }
  ianaCache.set(zone, valid);
  return valid;
}

/**
 * Resolves a user's configured timezone to a canonical IANA identifier or valid
 * zone string. Maps legacy "WAT" -> "Africa/Lagos" and never defaults every user
 * to Lagos when missing or invalid.
 */
export function resolveIanaTimeZone(timezone?: string | null): string | null {
  if (typeof timezone !== "string") return null;
  const trimmed = timezone.trim();
  if (!trimmed) return null;
  const legacy = LEGACY_USER_TIMEZONES[trimmed.toUpperCase()];
  if (legacy) return legacy;
  if (trimmed.includes("/") && isValidIanaZone(trimmed)) return trimmed;
  if (trimmed.toUpperCase() in FIXED_ABBR_MINUTES && isValidIanaZone(trimmed.toUpperCase())) {
    return trimmed.toUpperCase();
  }
  return isValidIanaZone(trimmed) ? trimmed : null;
}

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function getZonedParts(date: Date, zone: string): ZonedParts | null {
  const fixedOffset = FIXED_ABBR_MINUTES[zone.toUpperCase()];
  if (fixedOffset !== undefined && !zone.includes("/")) {
    const shifted = new Date(date.getTime() + fixedOffset * 60_000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
    };
  }
  if (!isValidIanaZone(zone)) return null;
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(date);
  const val = (t: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === t)?.value);
  const year = val("year");
  const month = val("month");
  const day = val("day");
  const hour = val("hour");
  const minute = val("minute");
  const second = val("second");
  if (![year, month, day, hour, minute, second].every(Number.isFinite)) return null;
  return { year, month, day, hour, minute, second };
}

function zoneOffsetMinutesAt(utcMs: number, zone: string): number | null {
  const fixed = FIXED_ABBR_MINUTES[zone.toUpperCase()];
  if (fixed !== undefined && !zone.includes("/")) return fixed;
  const p = getZonedParts(new Date(utcMs), zone);
  if (!p) return null;
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncatedUtc = Math.floor(utcMs / 1000) * 1000;
  return Math.round((wallAsUtc - truncatedUtc) / 60_000);
}

/** Converts a calendar wall-clock time in an IANA/fixed zone into UTC ms. Rejects non-existent DST gaps. */
function wallTimeToUtcMs(p: ZonedParts, zone: string): number | null {
  const probe = new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second));
  if (
    probe.getUTCFullYear() !== p.year ||
    probe.getUTCMonth() + 1 !== p.month ||
    probe.getUTCDate() !== p.day ||
    probe.getUTCHours() !== p.hour ||
    probe.getUTCMinutes() !== p.minute ||
    probe.getUTCSeconds() !== p.second
  ) {
    return null;
  }

  const fixed = FIXED_ABBR_MINUTES[zone.toUpperCase()];
  if (fixed !== undefined && !zone.includes("/")) {
    return probe.getTime() - fixed * 60_000;
  }

  const guessUtc = probe.getTime();
  const off1 = zoneOffsetMinutesAt(guessUtc, zone);
  if (off1 === null) return null;
  let candidate = guessUtc - off1 * 60_000;
  const off2 = zoneOffsetMinutesAt(candidate, zone);
  if (off2 === null) return null;
  if (off2 !== off1) candidate = guessUtc - off2 * 60_000;

  const verify = getZonedParts(new Date(candidate), zone);
  if (
    !verify ||
    verify.year !== p.year ||
    verify.month !== p.month ||
    verify.day !== p.day ||
    verify.hour !== p.hour ||
    verify.minute !== p.minute
  ) {
    return null;
  }
  return candidate;
}

function addCalendarDay(p: { year: number; month: number; day: number }): {
  year: number;
  month: number;
  day: number;
} {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function parseStrictIsoTimestamp(text: string, scannedAtMs: number): Date | null {
  const re =
    /\b(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)\b/g;
  const matches = Array.from(text.matchAll(re));
  if (!matches.length) return null;

  const uniqueTimes = new Set<number>();
  for (const m of matches) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = m[6] ? Number(m[6]) : 0;
    const tzToken = m[7];

    const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() + 1 !== month ||
      check.getUTCDate() !== day ||
      check.getUTCHours() !== hour ||
      check.getUTCMinutes() !== minute ||
      check.getUTCSeconds() !== second
    ) {
      return null;
    }

    let offsetMin = 0;
    if (tzToken !== "Z") {
      const sign = tzToken.startsWith("-") ? -1 : 1;
      const digits = tzToken.slice(1).replace(":", "");
      offsetMin = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
    }
    uniqueTimes.add(check.getTime() - offsetMin * 60_000);
  }

  // Conflicting timestamps in one field are ambiguous.
  if (uniqueTimes.size !== 1) return null;
  const [ms] = Array.from(uniqueTimes);
  return ms > scannedAtMs ? new Date(ms) : null;
}

/** Reject truncated ISO strings like "2026-12-11T20:5" or date-time without offset. */
function hasMalformedOrNaiveIsoTimestamp(text: string): boolean {
  const anyT = text.match(/\b\d{4}-\d{1,2}-\d{1,2}T[^\s,.;)]*/g);
  if (!anyT) return false;
  return anyT.some(
    (tok) =>
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.test(
        tok,
      ),
  );
}

function resolveClockZoneToken(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (upper === "WAT") return "Africa/Lagos";
  if (upper in FIXED_ABBR_MINUTES) return upper;
  if (trimmed.includes("/") && isValidIanaZone(trimmed)) return trimmed;
  return null;
}

type ClockParseResult =
  | { status: "none" }
  | { status: "invalid" }
  | { status: "matched"; date: Date; zone: string };

function parseClockTimeWithZone(text: string, scannedAtMs: number): ClockParseResult {
  // Detect bare clock ranges like "06:15 - 07:00" or unzoned clock times.
  if (/\b\d{1,2}:\d{2}\s*(?:AM|PM)?\s*(?:-|to)\s*\d{1,2}:\d{2}/i.test(text)) {
    return { status: "invalid" };
  }

  // Match explicit clock times optionally followed by AM/PM and a timezone token.
  // Excludes ISO timestamps (`T` before time or `:ss` with `Z`/`+HH:MM`).
  const clockRe =
    /(?<![T\d:-])(\d{1,2}):(\d{2})(?:\s*(AM|PM))?(?:\s+([A-Za-z_]+(?:\/[A-Za-z_]+)*))?(?![:\d])/gi;

  const validCandidates: { ms: number; zone: string }[] = [];
  for (const m of text.matchAll(clockRe)) {
    const rawHour = m[1];
    const hourNum = Number(rawHour);
    const minNum = Number(m[2]);
    const ampm = m[3]?.toUpperCase();
    const rawZone = m[4];

    // If preceded by a decimal/price indicator or looks malformed (>23 or >59): reject.
    if (minNum < 0 || minNum > 59) return { status: "invalid" };
    if (!rawZone) return { status: "invalid" };
    const resolvedZone = resolveClockZoneToken(rawZone);
    if (!resolvedZone) return { status: "invalid" };

    let hour24 = hourNum;
    if (ampm) {
      if (hourNum < 1 || hourNum > 12) return { status: "invalid" };
      if (ampm === "AM") hour24 = hourNum === 12 ? 0 : hourNum;
      else hour24 = hourNum === 12 ? 12 : hourNum + 12;
    } else {
      // Bare 24-hour clock requires two digits ("06:15 WAT"); single-digit "6:15 WAT" without AM/PM is ambiguous.
      if (rawHour.length !== 2 || hourNum < 0 || hourNum > 23) return { status: "invalid" };
    }

    const baseLocal = getZonedParts(new Date(scannedAtMs), resolvedZone);
    if (!baseLocal) return { status: "invalid" };

    let targetMs = wallTimeToUtcMs(
      {
        year: baseLocal.year,
        month: baseLocal.month,
        day: baseLocal.day,
        hour: hour24,
        minute: minNum,
        second: 0,
      },
      resolvedZone,
    );
    if (targetMs === null) return { status: "invalid" };

    if (targetMs <= scannedAtMs) {
      // Only allow natural overnight rollover across midnight when scan is in evening
      // and target clock is early morning within 12 hours ahead; otherwise reject past clock times.
      const nextDay = addCalendarDay(baseLocal);
      const nextDayMs = wallTimeToUtcMs(
        {
          year: nextDay.year,
          month: nextDay.month,
          day: nextDay.day,
          hour: hour24,
          minute: minNum,
          second: 0,
        },
        resolvedZone,
      );
      const isOvernightRollover =
        nextDayMs !== null &&
        baseLocal.hour >= 18 &&
        hour24 < 6 &&
        nextDayMs - scannedAtMs <= 12 * 3600_000;
      if (!isOvernightRollover) return { status: "invalid" };
      targetMs = nextDayMs;
    }

    validCandidates.push({ ms: targetMs, zone: resolvedZone });
  }

  if (!validCandidates.length) return { status: "none" };
  const uniqueMs = new Set(validCandidates.map((c) => c.ms));
  if (uniqueMs.size !== 1) return { status: "invalid" };

  return {
    status: "matched",
    date: new Date(validCandidates[0].ms),
    zone: validCandidates[0].zone,
  };
}

function parseExplicitDurationMs(text: string): number | null {
  // Reject ambiguous duration ranges like "15-30 minutes" or "1 to 2 hours".
  if (/\b\d+(?:\.\d+)?\s*(?:-|–|to)\s*\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/i.test(text)) {
    return null;
  }

  const durRe = /(?:^|[\s(~])(-?\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/gi;
  const matches = Array.from(text.matchAll(durRe));
  if (!matches.length) return null;

  const resolvedMinutes = new Set<number>();
  for (const m of matches) {
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    const unit = m[2].toLowerCase();
    let minutes = n;
    if (unit.startsWith("sec")) minutes = n / 60;
    else if (unit.startsWith("h")) minutes = n * 60;
    else if (unit.startsWith("d")) minutes = n * 1440;
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_DURATION_MINUTES) return null;
    resolvedMinutes.add(Math.round(minutes * 1000) / 1000);
  }

  if (resolvedMinutes.size !== 1) return null;
  const [onlyMinutes] = Array.from(resolvedMinutes);
  return Math.round(onlyMinutes * 60_000);
}

function parseTemporalCandidate(
  sourceField: string,
  rawText: unknown,
  kind: DynamicReminderKind,
  scannedAtMs: number,
  userTimeZone: string | null,
): ParsedScanReminder | null {
  if (typeof rawText !== "string") return null;
  const sourceText = rawText.trim();
  if (!sourceText || /^(null|undefined|none|n\/a|—|-)$/i.test(sourceText)) return null;

  if (hasMalformedOrNaiveIsoTimestamp(sourceText)) return null;

  const isoDate = parseStrictIsoTimestamp(sourceText, scannedAtMs);
  if (isoDate) {
    return {
      kind,
      remindAt: isoDate,
      remindAtIso: isoDate.toISOString(),
      sourceField,
      sourceText,
      timeZone: userTimeZone ?? "UTC",
      resolution: "iso",
      durationMinutes: Math.round(((isoDate.getTime() - scannedAtMs) / 60_000) * 100) / 100,
    };
  }
  // If an explicit ISO timestamp was present but rejected (past/invalid), do not fall back to another token inside that text.
  if (/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(sourceText)) return null;

  const clock = parseClockTimeWithZone(sourceText, scannedAtMs);
  if (clock.status === "invalid") return null;
  if (clock.status === "matched") {
    return {
      kind,
      remindAt: clock.date,
      remindAtIso: clock.date.toISOString(),
      sourceField,
      sourceText,
      timeZone: userTimeZone ?? clock.zone,
      resolution: "clock",
      durationMinutes: Math.round(((clock.date.getTime() - scannedAtMs) / 60_000) * 100) / 100,
    };
  }

  const durationMs = parseExplicitDurationMs(sourceText);
  if (durationMs !== null) {
    const remindAt = new Date(scannedAtMs + durationMs);
    return {
      kind,
      remindAt,
      remindAtIso: remindAt.toISOString(),
      sourceField,
      sourceText,
      timeZone: userTimeZone ?? "UTC",
      resolution: "duration",
      durationMinutes: Math.round((durationMs / 60_000) * 100) / 100,
    };
  }

  return null;
}

function getCheckBackCandidates(result: Record<string, any>): { field: string; text: unknown }[] {
  const candidates: { field: string; text: unknown }[] = [];
  const schedule = result.alerts?.next_check_schedule;
  if (Array.isArray(schedule) && schedule.length > 0) {
    const first = schedule[0];
    if (typeof first === "string") {
      candidates.push({ field: "alerts.next_check_schedule[0]", text: first });
    } else if (first && typeof first === "object") {
      candidates.push({ field: "alerts.next_check_schedule[0].time", text: first.time });
    }
  }
  candidates.push({ field: "next_scan_suggestion", text: result.next_scan_suggestion });
  candidates.push({ field: "alerts.next_check", text: result.alerts?.next_check });
  candidates.push({
    field: "next_check_trigger",
    text: result.next_check_trigger ?? result.alerts?.next_check_trigger,
  });
  return candidates;
}

function getSetupExpiryCandidates(result: Record<string, any>): { field: string; text: unknown }[] {
  return [
    { field: "pending_order.trigger_condition", text: result.pending_order?.trigger_condition },
    {
      field: "pending_order.pending_note",
      text: result.pending_order?.pending_note ?? result.pending_order?.note ?? result.pending_note,
    },
    { field: "execution.expiry_suggestion", text: result.execution?.expiry_suggestion },
    { field: "binary_expiry", text: result.binary_expiry },
  ];
}

function parseScannedAtMs(scannedAt: string | number | Date): number | null {
  const ms = scannedAt instanceof Date ? scannedAt.getTime() : new Date(scannedAt).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function parseCheckBackReminder(
  result: Record<string, any> | null | undefined,
  opts: ParseReminderOptions,
): ParsedScanReminder | null {
  if (!result || typeof result !== "object") return null;
  const scannedAtMs = parseScannedAtMs(opts.scannedAt);
  if (scannedAtMs === null) return null;
  const userTz = resolveIanaTimeZone(opts.userTimeZone);

  for (const { field, text } of getCheckBackCandidates(result)) {
    const parsed = parseTemporalCandidate("check_back", text, "check_back", scannedAtMs, userTz);
    if (parsed) {
      return { ...parsed, sourceField: field };
    }
  }
  return null;
}

export function parseSetupExpiryReminder(
  result: Record<string, any> | null | undefined,
  opts: ParseReminderOptions,
): ParsedScanReminder | null {
  if (!result || typeof result !== "object") return null;
  const scannedAtMs = parseScannedAtMs(opts.scannedAt);
  if (scannedAtMs === null) return null;
  const userTz = resolveIanaTimeZone(opts.userTimeZone);

  for (const { field, text } of getSetupExpiryCandidates(result)) {
    const parsed = parseTemporalCandidate("setup_expiry", text, "setup_expiry", scannedAtMs, userTz);
    if (parsed) {
      return { ...parsed, sourceField: field };
    }
  }
  return null;
}

export function parseDynamicScanReminders(
  result: Record<string, any> | null | undefined,
  opts: ParseReminderOptions,
): ParsedDynamicScanReminders {
  const userTimeZone = resolveIanaTimeZone(opts.userTimeZone);
  return {
    userTimeZone,
    check_back: parseCheckBackReminder(result, opts),
    setup_expiry: parseSetupExpiryReminder(result, opts),
  };
}

/** Formats a UTC reminder timestamp into the target timezone (null if invalid). */
export function formatReminderLocalTime(date: Date, timezone?: string | null): string | null {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
  const zone = resolveIanaTimeZone(timezone);
  if (!zone) return null;
  const parts = getZonedParts(date, zone);
  if (!parts) return null;
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")} (${zone})`;
}
