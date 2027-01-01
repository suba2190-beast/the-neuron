// Service Worker for The Neuron (Phase 1)
// Offline-first static app shell cache. Zero external network requests.
importScripts("./icon-data.js");

const CACHE_NAME = "the-neuron-shell-v2";
const ICON_DATA = self.THE_NEURON_ICONS;
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./db.js",
  "./search.js",
  "./sample-data.js",
  "./manifest.webmanifest",
  "./icon-data.js",
  "./icons/icon.svg"
];

function iconResponse(relativePath) {
  const binary = atob(ICON_DATA[relativePath]);
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return new Response(bytes, { headers: { "Content-Type": "image/png" } });
}

const scopeUrl = new URL("./", self.location.href);
const iconUrls = new Map(
  Object.keys(ICON_DATA).map((p) => [new URL(p, self.location.href).href, p])
);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL.map((p) => new Request(new URL(p, self.location.href), { cache: "reload" })));
    for (const p of Object.keys(ICON_DATA)) await cache.put(new URL(p, self.location.href), iconResponse(p));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k !== CACHE_NAME && (k.startsWith("hari-gp-shell-") || k.startsWith("the-neuron-shell-")))
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(scopeUrl.pathname)) return;

  const icon = iconUrls.get(url.origin + url.pathname);
  if (icon) {
    event.respondWith(Promise.resolve(iconResponse(icon)));
    return;
  }

  // Navigation requests (including Android share_target GET ?title=...&text=...&url=...)
  if (event.request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const resp = await fetch(event.request);
        if (resp && resp.ok && !url.search) {
          const copy = resp.clone();
          const cache = await caches.open(CACHE_NAME);
          await cache.put(new URL("./index.html", self.location.href), copy);
        }
        return resp;
      } catch {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match(new URL("./index.html", self.location.href))) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(event.request);
    if (cached) return cached;
    const resp = await fetch(event.request);
    if (resp && resp.ok) await cache.put(event.request, resp.clone());
    return resp;
  })());
});
