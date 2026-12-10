/* Nairn sign-in kiosk service worker.
   Scope is pinned to /visitors.html so it NEVER controls the main dashboard at /.
   - Shell (visitors.html): network-first, cache fallback → always fresh when online,
     still opens when the tablet is offline (localStorage then serves the roll-call).
   - Static assets (logo, icons, manifest): stale-while-revalidate → instant loads.
   - Everything else (the Apps Script API, POSTs, cross-origin) passes straight through. */
const V = "nairn-kiosk-v1";
const SHELL = "/visitors.html";
const ASSETS = [
  SHELL,
  "/bme_logo_v2.png",
  "/visitors.webmanifest",
  "/visitors-icon-192.png",
  "/visitors-icon-512.png",
  "/visitors-icon-maskable-512.png",
];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(V).then((c) => c.addAll(ASSETS)).catch(() => {}));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== V) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;                 // sign-in/out POSTs go to the network
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;        // the Google Apps Script API: untouched

  // The page itself: network-first so a redeploy shows up immediately; cache when offline.
  if (req.mode === "navigate" || url.pathname === SHELL) {
    e.respondWith((async () => {
      try {
        const net = await fetch(req);
        (await caches.open(V)).put(SHELL, net.clone());
        return net;
      } catch (_) {
        return (await caches.match(SHELL)) || Response.error();
      }
    })());
    return;
  }

  // Known static assets: serve from cache instantly, refresh in the background.
  if (ASSETS.includes(url.pathname)) {
    e.respondWith((async () => {
      const hit = await caches.match(url.pathname);
      const net = fetch(req).then((r) => {
        if (r && r.ok) caches.open(V).then((c) => c.put(url.pathname, r.clone()));
        return r;
      }).catch(() => null);
      return hit || (await net) || Response.error();
    })());
  }
});
