// The minimised view: a thin strip for a conductor's glance, shown instead of the page when the
// window is very short or very narrow (Split View or Slide Over on an iPad, a small desktop window).
//
//   'h'  the window is less than a quarter of the screen high: a strip along the top, full width
//   'v'  the window is less than a quarter of the screen wide: the same strip turned anticlockwise,
//        along the left edge, full height (the controls at the bottom, the values at the top)
//   ''   the normal page
//
// The mode is set as <body data-mini="h|v">, so that the style sheet can switch the layout, and the
// window's size as the CSS variables --viewport-width and --viewport-height (pixels), which are
// steadier than vw and vh on iOS.

export const MINI_SCREEN_FRACTION = 0.25;   // of the screen's height (or width) the window must be under
export const MINI_HYSTERESIS = 1.08;        // leave the strip only once the window is this much past it

/**
 * The mode for a window of `width` x `height` on a screen of `screenWidth` x `screenHeight`, both in
 * the screen's current orientation. `previous` is the mode now, for the hysteresis: a window resized
 * back and forth around the threshold does not flip between the two layouts.
 *
 * @returns {'h'|'v'|''}
 */
export function miniModeFor({ width, height, screenWidth, screenHeight, previous = '' }) {
    if (!(width > 0 && height > 0 && screenWidth > 0 && screenHeight > 0)) { return ''; }
    const heightRatio = height / screenHeight;
    const widthRatio = width / screenWidth;
    const limit = (mode) => MINI_SCREEN_FRACTION * (previous === mode ? MINI_HYSTERESIS : 1);
    const short = heightRatio < limit('h');
    const narrow = widthRatio < limit('v');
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
 * the start and whenever the mode changes.
 *
 * @returns {{readonly mode: 'h'|'v'|'', readonly active: boolean}}
 */
export function watchMiniMode(onChange) {
    let mode = '';
    const root = document.documentElement;
    const update = () => {
        const width = window.innerWidth;
        const height = window.innerHeight;
        root.style.setProperty('--viewport-width', `${width}px`);
        root.style.setProperty('--viewport-height', `${height}px`);
        const next = miniModeFor({ width, height, ...screenSize(), previous: mode });
        if (next === mode) { return; }
        mode = next;
        if (mode) { document.body.dataset.mini = mode; } else { delete document.body.dataset.mini; }
        onChange(mode);
    };
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    screen.orientation?.addEventListener?.('change', update);
    update();
    // The first call does not report the normal page, which is what the page starts as.
    return {
        get mode() { return mode; },
        get active() { return mode !== ''; },
    };
}
