/* NjikoTrade Web Push messaging service worker.
   Handles push delivery + notification clicks only — it is NOT an app-shell
   cache and never intercepts fetches. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "NjikoTrade", body: event.data ? event.data.text() : "" };
  }

  const title = payload.title || "NjikoTrade";
  const options = {
    body: payload.body || "",
    icon: payload.icon || "/notification-icon.png",
    badge: payload.badge || "/notification-icon.png",
    tag: payload.tag || undefined,
    renotify: Boolean(payload.tag),
    data: { url: payload.url || "/scan", ...(payload.data || {}) },
    vibrate: [120, 60, 120, 60, 200],
    requireInteraction: Boolean(payload.requireInteraction),
    timestamp: Date.now(),
  };

  event.waitUntil(self.registration.showNotification(title, options));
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
            if ("navigate" in client) await client.navigate(target);
            return;
          } catch {
            /* fall through to openWindow */
          }
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })(),
  );
});
