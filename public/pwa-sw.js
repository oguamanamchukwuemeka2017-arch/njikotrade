/* NjikoTrade Static Offline Shell Worker (C11)
 * Never touches root `/` Monetag verification (/sw.js) and NEVER caches
 * Supabase Auth, REST, wallet balances, subscriptions, or scan actions.
 */

const SHELL_CACHE = "njikotrade-shell-v1";
const SHELL_URLS = ["/offline.html", "/manifest.webmanifest"];

const FORBIDDEN_PATTERNS = [
  "/auth/v1/",
  "/rest/v1/",
  "/functions/v1/",
  "/api/",
  "/_serverFn",
  "supabase.co",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SIGN_OUT_PURGE") {
    event.waitUntil(
      caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))),
      ),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = req.url;
  if (FORBIDDEN_PATTERNS.some((p) => url.includes(p))) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() => caches.match("/offline.html").then((r) => r || Response.error())),
    );
    return;
  }

  const parsed = new URL(url);
  if (
    parsed.origin === self.location.origin &&
    /\.(?:css|js|woff2?|png|jpg|jpeg|webp|svg|ico|webmanifest)$/i.test(parsed.pathname)
  ) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((resp) => {
            if (resp && resp.ok) {
              const copy = resp.clone();
              caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
            }
            return resp;
          }),
      ),
    );
  }
});
