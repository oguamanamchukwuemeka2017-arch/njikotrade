export type ParsedNotificationDestination = {
  to: string;
  search?: Record<string, string>;
  hash?: string;
  href: string;
};

/**
 * Validates and splits a stored notification URL into safe internal router
 * props (`to`, `search`, `hash`). External or protocol-relative URLs fall back
 * to `/`.
 */
export function parseNotificationDestination(
  rawUrl: string | null | undefined,
): ParsedNotificationDestination {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return { to: "/", href: "/" };
  }

  try {
    const parsed = new URL(trimmed, "https://njikotrade.local");
    if (parsed.origin !== "https://njikotrade.local") {
      return { to: "/", href: "/" };
    }
    const to = parsed.pathname || "/";
    const search: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      search[key] = value;
    });
    const hash = parsed.hash ? parsed.hash.slice(1) : undefined;
    const href = `${to}${parsed.search}${parsed.hash}`;
    return {
      to,
      ...(Object.keys(search).length > 0 ? { search } : {}),
      ...(hash ? { hash } : {}),
      href: href || "/",
    };
  } catch {
    return { to: "/", href: "/" };
  }
}
