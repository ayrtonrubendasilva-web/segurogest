const CACHE_NAME = "segurogest-static-v2";
const STATIC_ASSETS = [
  "/",
  "/index.html",
  "/style.css",
  "/app.js",
  "/config.js",
  "/manifest.webmanifest",
  "/icon-192.svg",
  "/icon-512.svg"
];
const STATIC_ASSET_PATHS = new Set(STATIC_ASSETS);

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key !== CACHE_NAME)
          .map(key => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Solo se cachean los archivos estáticos de la app. Las rutas de la API
  // (login, resumen, clientes, etc.) siempre van directo al servidor.
  if (!STATIC_ASSET_PATHS.has(url.pathname)) return;

  event.respondWith(
    fetch(request)
      .then(response => {
        if (response.ok) {
          const copia = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copia));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
