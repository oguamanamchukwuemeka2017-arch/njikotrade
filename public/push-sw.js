/* NjikoTrade Web Push messaging service worker.
   Handles push delivery + notification clicks only — it is NOT an app-shell
   cache and never intercepts fetches. */

const PUSH_ASSET_CACHE = "njikotrade-push-assets-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(PUSH_ASSET_CACHE)
      .then((cache) => cache.add("/notification-icon.png").catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "NjikoTrade", body: event.data ? event.data.text() : "" };
  }

  const title =
    typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : "NjikoTrade";
  const body =
    typeof payload.body === "string" && payload.body.trim()
      ? payload.body.trim()
      : "Open NjikoTrade to view.";
  const rawUrl = (payload.data && payload.data.url) || payload.url || "/scan";
  const safeUrl =
    typeof rawUrl === "string" && rawUrl.startsWith("/") && !rawUrl.startsWith("//")
      ? rawUrl
      : "/scan";
  const data = { ...(payload.data || {}), url: safeUrl };

  const options = {
    body,
    icon: payload.icon || "/notification-icon.png",
    badge: payload.badge || "/notification-icon.png",
    tag: typeof payload.tag === "string" && payload.tag.trim() ? payload.tag.trim() : undefined,
    data,
    ...(payload.requireInteraction ? { requireInteraction: true } : {}),
  };

  event.waitUntil(
    self.registration.showNotification(title, options).catch(() =>
      self.registration.showNotification(title, {
        body,
        data,
      }),
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawTarget = (event.notification.data && event.notification.data.url) || "/";
  const safePath =
    typeof rawTarget === "string" && rawTarget.startsWith("/") && !rawTarget.startsWith("//")
      ? rawTarget
      : "/";
  const target = new URL(safePath, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of all) {
        if ("focus" in client) {
          try {
            await client.focus();
            if ("navigate" in client) {
              try {
                await client.navigate(target);
                return;
              } catch {
                // Fallback for iOS Home Screen PWAs where client.navigate may reject on frozen tabs
              }
            }
            if ("postMessage" in client) {
              client.postMessage({ type: "NJIKO_NAVIGATE", url: safePath });
              return;
            }
          } catch {
            /* fall through to openWindow */
          }
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })(),
  );
});
