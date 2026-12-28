// node tests/mini-mode.test.mjs
// When js/mini-mode.js switches to the minimised strip: below a quarter of the screen's height (a strip
// along the top) or below 300 px of width (turned, along the left edge), along the longer side when the
// window is small both ways; and to the large layout up to 420 px of width. With some hysteresis.

import { lineRange } from '../js/mini-strip.js';
import { miniModeFor, MINI_SCREEN_FRACTION, MINI_HYSTERESIS } from '../js/mini-mode.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

const desktop = { screenWidth: 1920, screenHeight: 1080 };
const mode = (size, previous = '') => miniModeFor({ ...desktop, ...size, previous });

check('a full window is the page', mode({ width: 1920, height: 1000 }) === '');
check('a short window is the strip along the top', mode({ width: 1200, height: 200 }) === 'h');
check('a narrow window is the turned strip', mode({ width: 299, height: 900 }) === 'v');
check('just above a quarter of the height is the page', mode({ width: 1200, height: 0.26 * 1080 }) === '');
check('just below a quarter of the height is the strip', mode({ width: 1200, height: 0.24 * 1080 }) === 'h');

{   // hysteresis
    const between = 1080 * MINI_SCREEN_FRACTION * (1 + (MINI_HYSTERESIS - 1) / 2);
    check('between the two limits: the strip stays', mode({ width: 1200, height: between }, 'h') === 'h');
    check('between the two limits: the page stays', mode({ width: 1200, height: between }, '') === '');
    const past = 1080 * MINI_SCREEN_FRACTION * MINI_HYSTERESIS + 1;
    check('past the upper limit: back to the page', mode({ width: 1200, height: past }, 'h') === '');
}

{   // small both ways: along the longer side, and it keeps its direction while it can
    check('small, wider than high: along the top', mode({ width: 400, height: 200 }) === 'h');
    check('small, higher than wide: turned', mode({ width: 200, height: 260 }) === 'v');
    check('small and square, already turned: stays turned', mode({ width: 250, height: 250 }, 'v') === 'v');
    check('small and turned, now wider: along the top', mode({ width: 400, height: 200 }, 'v') === 'h');
}

{   // the widths of the large layout, with their hysteresis
    check('420 wide is the large layout', mode({ width: 420, height: 900 }) === 'c');
    check('421 wide is the page', mode({ width: 421, height: 900 }) === '');
    check('large, up to 453: stays large', mode({ width: 453, height: 900 }, 'c') === 'c');
    check('large, 454: the page', mode({ width: 454, height: 900 }, 'c') === '');
    check('300 wide is the large layout', mode({ width: 300, height: 900 }) === 'c');
    check('turned, up to 323: stays turned', mode({ width: 323, height: 900 }, 'v') === 'v');
    check('turned, 325: the large layout', mode({ width: 325, height: 900 }, 'v') === 'c');
    check('narrow but short: along the top', mode({ width: 400, height: 260 }) === 'h');
}

{   // iPads: the smallest Slide Over window, any height, both ways up
    const on = (screenWidth, screenHeight) => (width, height) => miniModeFor({ screenWidth, screenHeight, width, height });
    check('12.9 inch, portrait', on(1024, 1366)(375, 488) === 'c');
    check('12.9 inch, landscape', on(1366, 1024)(375, 488) === 'c');
    check('12.9 inch, full height', on(1366, 1024)(375, 1024) === 'c');
    check('mini, portrait', on(744, 1133)(375, 488) === 'c');
    check('half of Split View is the page', on(1366, 1024)(678, 1024) === '');
}

{   // a phone's full screen is the page
    for (const [w, h] of [[280, 653], [320, 568], [360, 800], [375, 667], [393, 852], [430, 932]]) {
        const phone = (width, height, landscape) => miniModeFor(landscape
            ? { screenWidth: h, screenHeight: w, width, height } : { screenWidth: w, screenHeight: h, width, height });
        check(`phone ${w} x ${h}, portrait and landscape`, phone(w, h) === '' && phone(w, 0.8 * h) === ''
            && phone(h, w, true) === '' && phone(h, 0.7 * w, true) === '');
    }
}

{   // the range of the line over a band
    const range = (values) => lineRange({ min: -100, max: 25, step: 25 }, values).join();
    check('line range: small drift', range([0, -30, NaN]) === '-100,25');
    check('line range: grows by whole steps', range([-130, 40]) === '-150,50');
    check('line range: fixed without a step', lineRange({ min: 0, max: 100 }, [140]).join() === '0,100');
}

check('no size yet is the page', miniModeFor({ width: 0, height: 0, ...desktop }) === '');

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`);
process.exitCode = failures === 0 ? 0 : 1;
