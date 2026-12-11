const CACHE_NAME = "lamsa-shell-v18";
const APP_SHELL = [
  "/",
  "/index.html",
  "/offline.html",
  "/track.html",
  "/assets/tracking.css",
  "/assets/tracking.js",
  "/manifest.webmanifest",
  "/assets/site.css",
  "/assets/store.js",
  "/assets/store-extras.js",
  "/data/districts.json",
  "/assets/branding/lamsa-logo-optimized.webp",
  "/assets/branding/lamsa-original-logo.png",
  "/assets/icons/icon-192.png",
  "/assets/icons/icon-512.png",
  "/assets/icons/apple-touch-icon.png"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Cache shell resources independently: one optional missing asset must not
    // prevent the storefront itself from becoming available offline.
    await Promise.allSettled(APP_SHELL.map(path => cache.add(path)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("lamsa-shell-") && key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/.netlify/functions/")) return;
  if (request.mode === "navigate") {
    // Never intercept or cache `/owner.html` (the owner dashboard) or unknown/private routes.
    if (!["/", "/index.html", "/track.html", "/offline.html"].includes(url.pathname)) return;
    event.respondWith(fetch(request).then(async response => {
      if (response.ok) {
        const cacheKey = url.pathname === "/" ? "/index.html" : url.pathname;
        event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(cacheKey, response.clone())).catch(() => {}));
      }
      return response;
    }).catch(async () => {
      const cacheKey = url.pathname === "/" ? "/index.html" : url.pathname;
      return (await caches.match(cacheKey)) || caches.match("/offline.html");
    }));
    return;
  }
  if (APP_SHELL.includes(url.pathname)) {
    // Network-first keeps the shell current after a release; cache is only an offline fallback.
    event.respondWith(fetch(request).then(async response => {
      if (response.ok) {
        try { await (await caches.open(CACHE_NAME)).put(request, response.clone()); } catch { /* Return the network response even if cache storage is full. */ }
      }
      return response;
    }).catch(async () => (await caches.match(request)) || Response.error()));
  }
});

self.addEventListener("push", event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = { body: event.data?.text() || "" }; }
  const title = String(payload.title || "تحديث من متجر لمسة").slice(0,100);
  const options = {
    body: String(payload.body || "يوجد تحديث جديد على طلبك.").slice(0,240),
    icon: "/assets/branding/lamsa-original-logo.png",
    badge: "/assets/branding/lamsa-original-logo.png",
    data: { url: typeof payload.url === "string" && payload.url.startsWith("/") ? payload.url : "/track.html" },
    tag: String(payload.tag || "lamsa-update").slice(0,80)
  };
  event.waitUntil(self.registration.showNotification(title, options));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = event.notification.data?.url || "/";
  event.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(list=>{
    for(const client of list){ if("focus" in client){ client.navigate(target); return client.focus(); } }
    return clients.openWindow(target);
  }));
});
