// Keeps the screen on while the microphone is in use (Screen Wake Lock API: Chromium, and Safari 16.4+
// on macOS and iOS). Without the API, or when it is refused (low battery), nothing happens.
//
// The browser drops the lock whenever the page is hidden, so it is taken again when the page is back.

let sentinel = null;
let wanted = false;

async function acquire() {
    if (!wanted || sentinel || !('wakeLock' in navigator) || document.visibilityState !== 'visible') { return; }
    try {
        const lock = await navigator.wakeLock.request('screen');
        if (!wanted) { lock.release().catch(() => {}); return; }     // released while it was being granted
        sentinel = lock;
        lock.addEventListener('release', () => { if (sentinel === lock) { sentinel = null; } });
    } catch (error) {
        console.warn('screen wake lock refused:', error.message || error);
    }
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { acquire(); } });

/** Keep the screen on (true) or let it sleep again (false). */
export function keepScreenOn(on) {
    wanted = on;
    if (on) {
        acquire();
    } else if (sentinel) {
        const lock = sentinel;
        sentinel = null;
        lock.release().catch(() => {});
    }
}
