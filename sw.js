/**
 * TunerLite Service Worker
 * Strategy: Cache-first for shell assets, network-fallback for everything else.
 * The audio processing runs entirely on the main thread — no network needed after install.
 */

const CACHE_NAME = "TunerLite-v1";

// All files that make up the app shell (offline-capable)
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/index.css",
  "./src/app.js",
  "./src/pitch-detector.js",
  "./src/note-utils.js",
  "./src/visualizer.js",
  "./icon-192.png",
  "./icon-512.png",
  // Google Fonts (cached at runtime on first load)
];

// ─── Install ────────────────────────────────────────────────────────────────

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => {
        console.log("[SW] Pre-caching shell assets");
        return cache.addAll(SHELL_ASSETS);
      })
      .then(() => {
        // Activate immediately without waiting for old SW to finish
        return self.skipWaiting();
      }),
  );
});

// ─── Activate ───────────────────────────────────────────────────────────────

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        return Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => {
              console.log("[SW] Deleting old cache:", key);
              return caches.delete(key);
            }),
        );
      })
      .then(() => self.clients.claim()),
  );
});

// ─── Fetch ──────────────────────────────────────────────────────────────────

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests
  if (request.method !== "GET") return;

  // Skip cross-origin requests (e.g. Google Fonts CSS loads fonts from fonts.gstatic.com)
  // We handle fonts separately with a stale-while-revalidate strategy
  if (url.origin !== location.origin) {
    if (url.hostname.includes("fonts")) {
      event.respondWith(cacheFirstStrategy(request));
    }
    return;
  }

  event.respondWith(cacheFirstStrategy(request));
});

/**
 * Cache-first: serve from cache, fall back to network, update cache on miss.
 */
async function cacheFirstStrategy(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);

  if (cached) {
    return cached;
  }

  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    // If we're offline and have no cached version, return a fallback
    const fallback = await cache.match("./index.html");
    return (
      fallback ||
      new Response("Offline — Please check your connection.", {
        status: 503,
        headers: { "Content-Type": "text/plain" },
      })
    );
  }
}
