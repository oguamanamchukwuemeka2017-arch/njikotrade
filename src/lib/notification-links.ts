export type ParsedNotificationDestination = {
  to: string;
  search?: Record<string, string>;
  hash?: string;
  href: string;
};

const SAFE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validates and splits a stored notification URL into safe internal router
 * props (`to`, `search`, `hash`). External or protocol-relative URLs fall back
 * to `/`; malformed `/messages/...` deep links fall back safely to `/messages`.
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
    let to = parsed.pathname || "/";
    if (to.startsWith("/messages")) {
      if (to !== "/messages") {
        const match = /^\/messages\/([^/]+)\/?$/.exec(to);
        if (!match || !SAFE_UUID_RE.test(match[1])) {
          return { to: "/messages", href: "/messages" };
        }
        to = `/messages/${match[1]}`;
      }
    }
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
