// Cache-first service worker, so the app works offline once installed.
//
// Simpler than the one in Choir-practice-midi-player: there is no range-request synthesis here, just
// static assets and a few settings (see js/settings.js). The assets are worth caching aggressively though --
// the model is about 0.85 MB and TF.js another 1.1 MB.

importScripts("./version.js");

// Cache storage is shared by all apps of the same origin (on GitHub Pages, all of one user's), so only
// the caches with this prefix are this app's to delete.
const CACHE_PREFIX = "choir-pitch-monitor-";
const CACHE_NAME = `${CACHE_PREFIX}${self.APP_VERSION}`;
const SETTINGS_PATH = "./settings/";

// Resolves when activation, which copies the settings of the previous version into CACHE_NAME, has
// finished. A page can ask for them or store one while this worker is still activating.
let activationComplete = Promise.resolve();

// Everything needed to run offline. The model assets are listed explicitly because a cold start
// without them fails in a confusing way (the worker loads, then cannot fetch its weights).
// "./" is deliberately absent: the app has no index.html, so the site root is a 404 on GitHub Pages
// and one failing URL makes cache.addAll() reject the whole install.
const PRECACHE = [
    "./pitch_monitor.html",
    "./pitch_monitor.css",
    "./pitch_monitor.js",
    "./constants.js",
    "./version.js",
    "./js/settings.js",
    "./manifest.json",
    "./icons/pitchmonitor-icon.svg",
    // Linked in the page: the favicon and the iOS home screen icons.
    "./icons/pitchmonitor-icon-16.png",
    "./icons/pitchmonitor-icon-120.png",
    "./icons/pitchmonitor-icon-152.png",
    "./icons/pitchmonitor-icon-167.png",
    "./icons/pitchmonitor-icon-180.png",
    // The artwork of the media session (lock screen and system media controls).
    "./icons/pitchmonitor-icon-square-128.png",
    "./icons/pitchmonitor-icon-square-256.png",
    "./icons/pitchmonitor-icon-square-512.png",
    "./icons/pitchmonitor-icon-square-1024.png",
    "./js/audio-source.js",
    "./js/icons.js",
    "./js/microphone.js",
    "./js/capture-worklet.js",
    "./js/level-meter.js",
    "./js/live-session.js",
    "./js/peak-store.js",
    "./js/file-name.js",
    "./js/wake-lock.js",
    "./js/take-recorder.js",
    "./js/fisheye.js",
    "./js/time-axis.js",
    "./js/time-chart.js",
    "./js/ensemble-chart.js",
    "./js/pitch-chart.js",
    "./js/pitch-data.js",
    "./js/mini-mode.js",
    "./js/mini-strip.js",
    "./worker/analysis-worker.js",
    "./worker/salience-model.js",
    "./worker/backend.js",
    "./worker/notes.js",
    "./worker/ensemble.js",
    "./worker/pitch-tracker.js",
    "./worker/ensemble-pipeline.js",
    "./worker/resampler.js",
    "./worker/live-analyser.js",
    "./worker/recorder-worker.js",
    "./worker/capture-worker.js",
    "./worker/capture-assembler.js",
    "./worker/flac-worker.js",
    "./worker/take-gain.js",
    "./libraries/libflac/libflac.min.wasm.js",
    "./libraries/libflac/libflac.min.wasm.wasm",
    "./libraries/tfjs/tfjs.js",
    "./model/distill04_salience_tfjs/model.json",
    "./model/distill04_salience_tfjs/group1-shard1of1.bin",
    // Bootstrap from the CDN, the same addresses as in the page: on a first visit the page loads them
    // before this worker is there to cache them.
    "https://cdn.jsdelivr.net/npm/bootstrap@5.3.8/dist/css/bootstrap.min.css",
    "https://cdn.jsdelivr.net/npm/bootstrap@5.3.8/dist/js/bootstrap.bundle.min.js",
];

self.addEventListener("install", (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        // addAll is atomic: one missing asset fails the whole install rather than leaving a cache
        // that is quietly incomplete.
        await cache.addAll(PRECACHE);
        // No skipWaiting() here: the new worker waits until the page, having told the user about
        // the update, sends it a 'skipWaiting' message (below).
    })());
});

/** Copy the stored settings of the cache `name` into the current one. */
async function copySettings(name) {
    const from = await caches.open(name);
    const to = await caches.open(CACHE_NAME);
    for (const request of await from.keys()) {
        if (!request.url.includes("/settings/")) { continue; }
        const response = await from.match(request);
        if (response) { await to.put(request, response); }
    }
}

self.addEventListener("activate", (event) => {
    const activation = (async () => {
        const oldNames = (await caches.keys())
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
            // Oldest version first, so that the newest settings win.
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        // Copied before any is deleted: a failure leaves the old caches in place.
        for (const name of oldNames) { await copySettings(name); }
        await Promise.all(oldNames.map((name) => caches.delete(name)));
        await self.clients.claim();
        // 'controllerchange' is unreliable on iOS, so also tell the open pages to reload.
        for (const client of await self.clients.matchAll({ includeUncontrolled: true })) {
            client.postMessage({ type: "activated" });
        }
    })();
    activationComplete = activation.catch((error) => console.warn("activation failed:", error));
    event.waitUntil(activation);
});

/** Every stored setting, by key. */
async function readSettings() {
    const cache = await caches.open(CACHE_NAME);
    const settings = {};
    for (const request of await cache.keys()) {
        const key = request.url.split("/settings/")[1];
        if (key) { settings[key] = await (await cache.match(request)).json(); }
    }
    return settings;
}

self.addEventListener("message", (event) => {
    const { type, key, value } = event.data ?? {};
    if (type === "skipWaiting") { self.skipWaiting(); }
    if (type === "storeSetting") {
        event.waitUntil((async () => {
            await activationComplete;
            const cache = await caches.open(CACHE_NAME);
            await cache.put(`${SETTINGS_PATH}${key}`, new Response(JSON.stringify(value), {
                headers: { "Content-Type": "application/json" },
            }));
        })());
    }
    if (type === "loadSettings") {
        const port = event.ports[0];
        event.waitUntil((async () => {
            await activationComplete;
            port.postMessage(await readSettings());
        })());
    }
});

self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") { return; }

    event.respondWith((async () => {
        // Page loads ignore the query string, so pitch_monitor.html?DEBUG=true is served from the cached
        // page, also offline. Other requests (scripts, model files) still match on their full URL.
        const own = await caches.open(CACHE_NAME);
        const cached = await own.match(request, { ignoreSearch: request.mode === "navigate" });
        if (cached) { return cached; }

        try {
            const response = await fetch(request);
            // Cache successful same-origin responses and the CDN's opaque ones alike: Bootstrap is
            // loaded cross-origin, and an opaque response still replays correctly offline.
            if (response && (response.ok || response.type === "opaque")) {
                own.put(request, response.clone());
            }
            return response;
        } catch (error) {
            // Offline and not cached. Returning a real error beats a hanging request.
            return new Response(`Offline and not cached: ${request.url}`, {
                status: 504,
                headers: { "Content-Type": "text/plain" },
            });
        }
    })());
});
