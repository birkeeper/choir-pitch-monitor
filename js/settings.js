// The settings kept between visits, as in Choir-practice-midi-player: the service worker keeps them
// in its cache, as ./settings/<key>, and copies them to the new cache when the app is updated.
// Without a service worker nothing is kept, and the app starts with its defaults.

// How long the start of the app waits for the stored settings.
const LOAD_TIMEOUT_MS = 2000;

/**
 * The stored settings by key; empty if there are none, or if the service worker does not answer in
 * time.
 *
 * @returns {Promise<Object<string, *>>}
 */
export async function loadSettings() {
    if (!('serviceWorker' in navigator)) { return {}; }
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, LOAD_TIMEOUT_MS, {}); });
    const answer = navigator.serviceWorker.ready.then((registration) => new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (event) => {
            channel.port1.close();
            resolve(event.data ?? {});
        };
        registration.active.postMessage({ type: 'loadSettings' }, [channel.port2]);
    }));
    try {
        return await Promise.race([answer, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/** Keep a setting. On a first visit it is sent once the service worker is installed. */
export function storeSetting(key, value) {
    navigator.serviceWorker?.ready.then((registration) => {
        registration.active.postMessage({ type: 'storeSetting', key, value });
    });
}
