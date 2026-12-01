"use strict";

const broadcast = new BroadcastChannel("hzsw-channel");
const cacheName = "v21";
const cacheList = [
  "/",
  "/offline/",
  "/404.html",
  "/notifications.js",
  "/manifest.json",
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

function isCacheable(response) {
  return (
    response.ok &&
    !response.redirected &&
    response.status !== 206 &&
    response.type === "basic"
  );
}

async function cacheEach(cache, urls) {
  let success = true;
  for (const url of urls) {
    try {
      console.info("Caching", url);
      await cache.add(url);
    } catch (error) {
      console.error("Failed to cache", url, error);
      success = false;
    }
  }

  return success;
}

oninstall = (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      const success = await cacheEach(cache, cacheList);
      broadcast.postMessage({
        type: success ? "SW_INSTALL_FINISH" : "SW_INSTALL_ERR",
      });
    })(),
  );
};

onfetch = (event) => {
  if (event.request.method !== "GET") return;
  let reqUrl;

  try {
    reqUrl = new URL(event.request.url);
  } catch (e) {
    console.error("Failed to parse URL", event.request.url, e);
    return;
  }

  if (reqUrl.origin !== self.location.origin) return;

  if (
    event.request.headers.has("range") ||
    ["video", "audio"].includes(event.request.destination)
  ) {
    return;
  }

  console.info("Fetching", event.request.url);

  if (event.request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(cacheName);

        try {
          const networkResponse = await fetch(event.request);

          if (isCacheable(networkResponse)) {
            console.info("Caching response", event.request.url);

            event.waitUntil(
              cache
                .put(event.request, networkResponse.clone())
                .catch((error) =>
                  console.warn(
                    "Failed to cache response",
                    event.request.url,
                    error,
                  ),
                ),
            );
          } else {
            console.info("Not caching response", event.request.url);
          }

          return networkResponse;
        } catch (error) {
          console.warn(
            "Navigation fetch failed; falling back to cache",
            event.request.url,
            error,
          );

          const cachedResponse = await cache.match(event.request);
          return cachedResponse || cache.match("/offline/");
        }
      })(),
    );

    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      const cachedResponse = await cache.match(event.request);

      const networkFetch = fetch(event.request, { cache: "no-cache" }).then(
        async (networkResponse) => {
          if (isCacheable(networkResponse)) {
            await cache.put(event.request, networkResponse.clone());
          }

          return networkResponse;
        },
      );

      if (cachedResponse) {
        event.waitUntil(
          networkFetch.catch((error) =>
            console.warn("Revalidation failed", event.request.url, error),
          ),
        );

        return cachedResponse;
      }

      try {
        return await networkFetch;
      } catch (error) {
        if (navigator.onLine) {
          console.warn("Network fetch failed", event.request.url, error);
        }

        return new Response("", { status: 504, statusText: "Offline" });
      }
    })(),
  );
};

onmessage = (event) => {
  if (event.data?.type !== "PRECACHE") return;
  const data = [...new Set(event.data.payload)];
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      const misses = [];
      for (const url of data) {
        if (!(await cache.match(url))) misses.push(url);
      }

      if (!misses.length) return;
      broadcast.postMessage({ type: "SW_PRECACHE" });
      const success = await cacheEach(cache, misses);
      broadcast.postMessage({
        type: success ? "SW_PRECACHE_FINISH" : "SW_PRECACHE_ERR",
      });
    })(),
  );
};

onactivate = (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map(async (cache) => {
          if (cache !== cacheName) {
            console.info("Removing old cache", cache);
            return caches.delete(cache);
          }
        }),
      );

      broadcast.postMessage({ type: "SW_ACTIVATED" });
    })(),
  );
};
