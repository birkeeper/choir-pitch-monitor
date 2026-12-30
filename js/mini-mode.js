// The minimised view: what a conductor needs at a glance, shown instead of the page when the window is
// small (Slide Over or Split View on an iPad, a small desktop window).
//
//   'h'  the window is less than a quarter of the screen high: a strip along the top, full width
//   'v'  the window is very narrow: the same strip turned anticlockwise, along the left edge, full
//        height (the controls at the bottom, the values at the top)
//   'c'  the window is narrow, as the smallest Slide Over window of an iPad is (375 px): the controls,
//        large values and two bands that fill the window's height
//   'z'  the zoomed view, asked for with the expand button: the large layout with values big enough to
//        read from about 4 m. It takes the page's place only: a window made small enough for one of
//        the modes above gets that mode, and the zoomed view returns when it is made larger again.
//   ''   the normal page
//
// A window that takes most of the screen's width is never narrow, however few pixels that is: an app
// that fills a phone's screen shows the page.
//
// The mode is set as <body data-mini="h|v|c|z">, so that the style sheet can switch the layout, and the
// window's size as the CSS variables --viewport-width and --viewport-height (pixels), which are
// steadier than vw and vh on iOS, and the screen's height as --screen-height, on which the sizes of
// the zoomed view are based.

export const MINI_SCREEN_FRACTION = 0.25;   // of the screen's height the window must be under for 'h'
export const MINI_STRIP_WIDTH = 300;        // CSS px the window must be under for 'v': too narrow for the controls of 'c'
export const MINI_LARGE_WIDTH = 420;        // CSS px the window may be wide for 'c'
export const MINI_MAX_WIDTH_FRACTION = 0.7; // of the screen's width the window must be under for 'v' and 'c'
export const MINI_HYSTERESIS = 1.08;        // leave a mode only once the window is this much past its limit

/**
 * The mode for a window of `width` x `height` on a screen of `screenWidth` x `screenHeight`, both in
 * the screen's current orientation. `previous` is the mode now, for the hysteresis: a window resized
 * back and forth around a limit does not flip between two layouts.
 *
 * @returns {'h'|'v'|'c'|''}
 */
export function miniModeFor({ width, height, screenWidth, screenHeight, previous = '' }) {
    if (!(width > 0 && height > 0 && screenWidth > 0 && screenHeight > 0)) { return ''; }
    const limit = (mode, value) => value * (previous === mode ? MINI_HYSTERESIS : 1);
    const partial = width < MINI_MAX_WIDTH_FRACTION * screenWidth;
    const short = height < limit('h', MINI_SCREEN_FRACTION * screenHeight);
    const narrow = partial && width < limit('v', MINI_STRIP_WIDTH);
    if (short && narrow) {
        // Small both ways: the strip runs along the window's longer side.
        if (previous === 'h' || previous === 'v') {
            // Keep the direction unless the window has clearly turned the other way.
            const keep = previous === 'h' ? width >= height : height >= width;
            if (keep) { return previous; }
        }
        return width >= height ? 'h' : 'v';
    }
    if (short) { return 'h'; }
    if (narrow) { return 'v'; }
    if (partial && width <= limit('c', MINI_LARGE_WIDTH)) { return 'c'; }
    return '';
}

/**
 * The screen's size in its current orientation. iOS gives screen.width and screen.height of the
 * portrait orientation whichever way the iPad is held, so the orientation is asked for separately.
 */
function screenSize() {
    const long = Math.max(screen.width, screen.height);
    const short = Math.min(screen.width, screen.height);
    let landscape;
    if (typeof screen.orientation?.type === 'string') {
        landscape = screen.orientation.type.startsWith('landscape');
    } else if (typeof window.orientation === 'number') {
        landscape = Math.abs(window.orientation) === 90;
    } else {
        landscape = screen.width >= screen.height;
    }
    return landscape ? { screenWidth: long, screenHeight: short } : { screenWidth: short, screenHeight: long };
}

/**
 * Follow the window's size and keep <body data-mini> up to date. `onChange(mode)` is called once at
 * the start and whenever the mode changes. `setZoomed` asks for the zoomed view or leaves it.
 *
 * @returns {{readonly mode: 'h'|'v'|'c'|'z'|'', readonly active: boolean,
 *     setZoomed: (on:boolean)=>void}}
 */
export function watchMiniMode(onChange) {
    let mode = '';
    let zoomed = false;
    const root = document.documentElement;
    // Pinched in, the page may report a smaller window (iOS); the window itself has not changed.
    const pinched = () => (window.visualViewport?.scale ?? 1) > 1.01;
    const apply = (next) => {
        if (next === mode) { return; }
        mode = next;
        if (mode) { document.body.dataset.mini = mode; } else { delete document.body.dataset.mini; }
        onChange(mode);
    };
    const update = () => {
        if (pinched()) { return; }
        const width = window.innerWidth;
        const height = window.innerHeight;
        const screenNow = screenSize();
        root.style.setProperty('--viewport-width', `${width}px`);
        root.style.setProperty('--viewport-height', `${height}px`);
        root.style.setProperty('--screen-height', `${screenNow.screenHeight}px`);
        const small = miniModeFor({ width, height, ...screenNow, previous: mode });
        apply(small || (zoomed ? 'z' : ''));
    };
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    screen.orientation?.addEventListener?.('change', update);
    update();
    // The first call does not report the normal page, which is what the page starts as.
    return {
        get mode() { return mode; },
        get active() { return mode !== ''; },
        setZoomed(on) {
            zoomed = on;
            // The buttons must work while pinched in too, when the window's size is not to be trusted.
            if (pinched()) { apply(on ? 'z' : ''); } else { update(); }
        },
    };
}
