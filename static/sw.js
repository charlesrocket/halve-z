"use strict";

const VERSION = "v2";
const CACHE_PREFIX = "hz-";
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
const OFFLINE_URL = "/offline/";
const NAVIGATION_TIMEOUT_MS = 5000;

const CORE_ASSETS = ["/", OFFLINE_URL, "/notifications.js", "/manifest.json"];

const OPTIONAL_ASSETS = [
  "/404.html",
  "/webfonts/Jersey10-Regular.woff2",
  "/webfonts/Pixeboy.woff2",
  "/webfonts/PressStart2P-latin-v15.woff2",
  "/webfonts/PressStart2P-latin-ext-v15.woff2",
  "/webfonts/PressStart2P-greek-v15.woff2",
  "/webfonts/PressStart2P-cyrillic-v15.woff2",
  "/webfonts/PressStart2P-cyrillic-ext-v15.woff2",
  "/webfonts/hack-bold.woff2",
  "/webfonts/hack-bolditalic.woff2",
  "/webfonts/hack-italic.woff2",
  "/webfonts/hack-regular.woff2",
];

const broadcast = new BroadcastChannel("hzsw-channel");

function notify(type) {
  try {
    broadcast.postMessage({ type });
  } catch (error) {
    console.warn("Failed to broadcast", type, error);
  }
}

function isCacheable(response) {
  return (
    response.ok &&
    !response.redirected &&
    response.status !== 206 &&
    response.type === "basic"
  );
}

const describe = (request) =>
  typeof request === "string" ? request : request.url;

async function cacheMatch(request) {
  try {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(request);
  } catch (error) {
    console.warn("Cache lookup failed", describe(request), error);
    return undefined;
  }
}

async function cachePut(request, response) {
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response);
  } catch (error) {
    console.warn("Failed to cache", describe(request), error);
  }
}

async function fetchAndCache(cache, url) {
  console.info("Caching", url);
  const response = await fetch(new Request(url, { cache: "no-cache" }));
  if (!isCacheable(response)) {
    throw new Error(`Not cacheable: ${url} (${response.status})`);
  }

  await cache.put(url, response);
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new DOMException("Timed out", "TimeoutError")),
      ms,
    );
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function normalizeUrls(payload) {
  if (!Array.isArray(payload)) return [];
  const urls = new Set();
  for (const item of payload) {
    if (typeof item !== "string" || !item.trim()) continue;
    try {
      const url = new URL(item.trim(), self.location.origin);
      if (url.origin !== self.location.origin) continue;

      url.hash = "";
      urls.add(url.pathname + url.search);
    } catch (error) {
      console.debug("Ignoring invalid precache entry", item, error);
    }
  }

  return [...urls];
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        await Promise.all(CORE_ASSETS.map((url) => fetchAndCache(cache, url)));

        const results = await Promise.allSettled(
          OPTIONAL_ASSETS.map((url) => fetchAndCache(cache, url)),
        );

        results.forEach((result, i) => {
          if (result.status === "rejected") {
            console.warn(
              "Optional asset not cached",
              OPTIONAL_ASSETS[i],
              result.reason,
            );
          }
        });

        notify("SW_INSTALL_FINISH");
      } catch (error) {
        console.error("Service worker install failed", error);
        notify("SW_INSTALL_ERR");
        throw error;
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch (error) {
          console.warn("Navigation preload unavailable", error);
        }
      }

      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key.startsWith(CACHE_PREFIX))
          .map((key) => {
            console.info("Removing old cache", key);
            return caches.delete(key);
          }),
      );

      await self.clients.claim();
      notify("SW_ACTIVATED");
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (request.method !== "GET") return;
  if (request.headers.has("range")) return;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin")
    return;

  let reqUrl;
  try {
    reqUrl = new URL(request.url);
  } catch (error) {
    console.error("Failed to parse URL", request.url, error);
    return;
  }

  if (reqUrl.origin !== self.location.origin) return;

  console.info("Fetching", request.url);

  event.respondWith(
    request.mode === "navigate"
      ? networkFirstNavigation(event)
      : staleWhileRevalidate(event),
  );
});

async function networkFirstNavigation(event) {
  const { request } = event;

  const network = (async () => {
    let response;
    try {
      response = await event.preloadResponse;
    } catch (error) {
      console.warn(
        "Navigation preload failed (normal fetch)",
        request.url,
        error,
      );
    }

    if (response?.type === "error") {
      console.warn(
        "Navigation preload returned an error response",
        request.url,
      );

      response = undefined;
    }

    response ||= await fetch(request);

    if (isCacheable(response)) {
      console.info("Caching response", request.url);
      event.waitUntil(cachePut(request, response.clone()));
    } else {
      console.info("Not caching response", request.url);
    }

    return response;
  })();

  event.waitUntil(network.catch(() => {}));

  try {
    return await withTimeout(network, NAVIGATION_TIMEOUT_MS);
  } catch (error) {
    console.warn("Navigation falling back to cache", request.url, error);

    const cached = await cacheMatch(request);
    if (cached) return cached;

    if (error.name === "TimeoutError") {
      try {
        return await network;
      } catch (networkError) {
        console.warn("Network failed after timeout", request.url, networkError);
      }
    }

    return (
      (await cacheMatch(OFFLINE_URL)) ||
      new Response("Offline mode", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      })
    );
  }
}

async function staleWhileRevalidate(event) {
  const { request } = event;
  const cached = await cacheMatch(request);

  const update = (async () => {
    const response = await fetch(request, { cache: "no-cache" });
    if (isCacheable(response)) {
      event.waitUntil(cachePut(request, response.clone()));
    }

    return response;
  })();

  if (cached) {
    event.waitUntil(
      update.catch((error) =>
        console.warn("Revalidation failed", request.url, error),
      ),
    );

    return cached;
  }

  try {
    return await update;
  } catch (error) {
    if (navigator.onLine) {
      console.warn("Network fetch failed", request.url, error);
    }

    return new Response("", { status: 504, statusText: "Offline" });
  }
}

let precacheQueue = Promise.resolve();

self.addEventListener("message", (event) => {
  const type = event.data?.type;

  if (type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }

  if (type !== "PRECACHE") return;

  const payload = event.data.payload;
  precacheQueue = precacheQueue
    .then(() => precache(payload))
    .catch((error) => {
      console.error("Precache failed", error);
      notify("SW_PRECACHE_ERR");
    });

  event.waitUntil(precacheQueue);
});

async function precache(payload) {
  const urls = normalizeUrls(payload);
  if (!urls.length) return;

  const cache = await caches.open(CACHE_NAME);
  const missing = [];
  for (const url of urls) {
    if (!(await cache.match(url))) missing.push(url);
  }

  if (!missing.length) return;

  console.info("Precache started", missing);
  notify("SW_PRECACHE");

  let success = true;
  for (const url of missing) {
    try {
      await fetchAndCache(cache, url);
    } catch (error) {
      success = false;
      console.warn("Failed to precache", url, error);
    }
  }

  notify(success ? "SW_PRECACHE_FINISH" : "SW_PRECACHE_ERR");
}
