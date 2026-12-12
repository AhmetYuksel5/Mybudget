// Basit service worker: uygulama kabuğunu önbelleğe alır, çevrimdışı açılabilsin.
// Veriler Firestore'un kendi çevrimdışı önbelleğinde tutulur.
const CACHE = "my-budget-v32";
const SHELL = ["/", "/index.html", "/css/app.css", "/js/app.js", "/js/import.js", "/js/analysis.js", "/js/categorize.js", "/js/text.js", "/js/insights.js", "/js/groups.js", "/js/kitchen.js", "/js/firebase.js", "/js/vault.js", "/js/firebase-config.js",
  "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Firebase SDK (gstatic): önce önbellek
  if (url.hostname === "www.gstatic.com") {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    })));
    return;
  }
  if (url.origin !== location.origin || url.pathname.startsWith("/__/")) return;
  // Kendi dosyalarımız: önce ağ, yoksa önbellek (güncellemeler hemen gelsin)
  e.respondWith(fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match("/index.html"))));
});
