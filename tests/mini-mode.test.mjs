// node tests/mini-mode.test.mjs
// When js/mini-mode.js switches to the minimised strip: below a quarter of the screen's height (a strip
// along the top) or width (turned, along the left edge), with some hysteresis, and along the longer
// side when the window is small both ways.

import { miniModeFor, MINI_SCREEN_FRACTION, MINI_HYSTERESIS } from '../js/mini-mode.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

const desktop = { screenWidth: 1920, screenHeight: 1080 };
const ipadLandscape = { screenWidth: 1366, screenHeight: 1024 };
const mode = (size, previous = '') => miniModeFor({ ...desktop, ...size, previous });

check('a full window is the page', mode({ width: 1920, height: 1000 }) === '');
check('a short window is the strip along the top', mode({ width: 1200, height: 200 }) === 'h');
check('a narrow window is the turned strip', mode({ width: 300, height: 900 }) === 'v');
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

{   // iPad Slide Over (about 320 pt of a 1366 pt wide screen) and a third of Split View
    const ipad = (width, height) => miniModeFor({ ...ipadLandscape, width, height });
    check('Slide Over on a large iPad is the turned strip', ipad(320, 1000) === 'v');
    check('half of Split View is the page', ipad(678, 1024) === '');
}

check('no size yet is the page', miniModeFor({ width: 0, height: 0, ...desktop }) === '');

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`);
process.exitCode = failures === 0 ? 0 : 1;
