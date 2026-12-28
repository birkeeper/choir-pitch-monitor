// node tests/time-axis.test.mjs
// The window of js/time-axis.js: how long it is (always two minutes), how it follows the live edge and the playhead, and
// that the fisheye keeps the window's edges where they are.

import { TimeAxis } from '../js/time-axis.js';
import { FRAME_DURATION, TIME_SECONDS_PER_PIXEL, TIME_DEFAULT_PLOT_WIDTH, FISHEYE_D_MAX } from '../constants.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}
const frames = (seconds) => Math.round(seconds / FRAME_DURATION);
const view = (axis) => `[${axis.viewStart.toFixed(1)}, ${axis.viewEnd.toFixed(1)}]`;
const near = (a, b) => Math.abs(a - b) < 1e-9;

check('a plot of the default width shows two minutes', near(TIME_DEFAULT_PLOT_WIDTH * TIME_SECONDS_PER_PIXEL, 120));

{   // a recording shorter than the window: the scale does not change
    const axis = new TimeAxis();
    axis.setRecording(60, frames(60));
    check('short recording: still two minutes of scale', axis.viewStart === 0 && axis.viewEnd === 120, view(axis));
    axis.setPlayhead(59);
    check('short recording: the playhead does not move the window', axis.viewStart === 0 && axis.viewEnd === 120);
    axis.setRecording(2, frames(2));
    check('a 2 s recording has the same scale', axis.viewStart === 0 && axis.viewEnd === 120 && axis.viewSpan === 120);
    axis.setRecording(0, 0);
    check('no recording: the same scale', axis.viewSpan === 120);
}

{   // a long one, played
    const axis = new TimeAxis();
    axis.setRecording(600, frames(600));
    check('long recording: the first two minutes', near(axis.viewStart, 0) && near(axis.viewEnd, 120), view(axis));
    axis.setPlayhead(50);
    check('the window stays while the playhead is inside it', near(axis.viewStart, 0));
    axis.setPlayhead(110);
    check('and still when it is not yet near the edge', near(axis.viewStart, 0));
    axis.setPlayhead(116);
    check('it turns a page near the right edge, the playhead at a tenth of the window',
        near(axis.viewStart, axis.playhead - 12) && near(axis.viewEnd - axis.viewStart, 120), view(axis));
    axis.setPlayhead(300);
    check('a seek forward moves it', axis.viewStart <= 300 && 300 <= axis.viewEnd && near(axis.viewStart, axis.playhead - 12), view(axis));
    axis.setPlayhead(5);
    check('a seek back to the start moves it back, not before 0', near(axis.viewStart, 0), view(axis));
    axis.setPlayhead(599);
    check('at the end the window ends with the recording', near(axis.viewEnd, 600) && near(axis.viewStart, 480), view(axis));
    check('timeAtFraction covers the window', near(axis.timeAtFraction(0), 480) && near(axis.timeAtFraction(1), 600)
        && near(axis.timeAtFraction(-1), 480) && near(axis.timeAtFraction(2), 600));
    // the playhead the window turned on: nothing happens to it
    check('the playhead is where it was put', Math.abs(axis.playhead - 599) <= FRAME_DURATION);
}

{   // a growing recording, live
    const axis = new TimeAxis();
    axis.setRecording(0, 0);
    axis.setLive(true);
    axis.extendRecording(30, frames(30));
    check('live, 30 s: the scale is already two minutes', near(axis.viewStart, 0) && near(axis.viewEnd, 120), view(axis));
    axis.extendRecording(120, frames(120));
    check('live, 2 min: the same window, now full', near(axis.viewStart, 0) && near(axis.viewEnd, 120), view(axis));
    axis.extendRecording(150, frames(150));
    check('live, 150 s: the newest two minutes', near(axis.viewStart, 30) && near(axis.viewEnd, 150), view(axis));
    axis.extendRecording(1800, frames(1800));
    check('live, 30 min: the newest two minutes', near(axis.viewStart, 1680) && near(axis.viewEnd, 1800), view(axis));
    axis.setPlayhead(1800);
    check('live: the playhead does not move the window', near(axis.viewStart, 1680));
    axis.setCursor(1700);
    axis.extendRecording(1801, frames(1801));
    check('the cursor survives growth', axis.cursor !== null && Math.abs(axis.cursor - 1700) < 0.02);

    // after the session: the same recording, played
    axis.setLive(false);
    axis.setRecording(1801, frames(1801));
    check('a new recording starts at its beginning, playhead 0', near(axis.viewStart, 0) && axis.playhead === 0 && axis.cursor === null, view(axis));
}

{   // a paused take: the playhead sits at the end and the window stays on the end
    const axis = new TimeAxis();
    axis.setRecording(0, 0);
    axis.setLive(true);
    axis.extendRecording(400, frames(400));
    axis.setLive(false);
    axis.setPlayhead(400.3);                      // a take a little longer than the frames analysed so far
    check('paused: the window stays at the end', near(axis.viewEnd, 400) && near(axis.viewStart, 280), view(axis));
    axis.extendRecording(401, frames(401));       // the backlog is still arriving
    check('frames still arriving do not throw the window away', axis.viewEnd >= 400, view(axis));
}

{   // the fisheye: the focus fixed, and a lens of D_max either side of it wherever the focus is. Near
    // the edge of the window it runs on past it (the charts clip what lands outside), so that the
    // magnification stays symmetrical around the focus.
    const axis = new TimeAxis();
    axis.setRecording(600, frames(600));
    axis.setPlayhead(300);                        // window [288, 408], the focus 12 s from its start
    axis.setZoom(4);
    const focus = axis.focus;
    check('zoom 4: the focus does not move', near(axis.map(focus, focus), focus));
    let symmetric = true;
    for (const d of [1, 5, 12, 30, 59]) {
        if (!near(axis.map(focus - d, focus) - focus, -(axis.map(focus + d, focus) - focus))) { symmetric = false; }
    }
    check('zoom 4: the lens is symmetrical around the focus, also across the window start', symmetric);
    check('zoom 4: the lens is not cut off at the window start', axis.map(axis.viewStart, focus) < axis.viewStart);
    check('zoom 4: the lens edges stay',
        near(axis.map(focus - FISHEYE_D_MAX, focus), focus - FISHEYE_D_MAX) && near(axis.map(focus + FISHEYE_D_MAX, focus), focus + FISHEYE_D_MAX));
    check('zoom 4: beyond the lens nothing moves',
        axis.map(focus + FISHEYE_D_MAX + 1, focus) === focus + FISHEYE_D_MAX + 1 && axis.map(focus - FISHEYE_D_MAX - 7, focus) === focus - FISHEYE_D_MAX - 7);
    check('zoom 4: a time near the focus is pushed away from it', axis.map(focus + 5, focus) > focus + 5);
    check('zoom 4: unmap undoes map', near(axis.unmap(axis.map(focus + 5, focus), focus), focus + 5));
    check('zoom 4: magnification is above 1 at the focus', axis.magnification(focus + 1, focus) > 1);
    // At the live edge the focus is the newest moment, at the end of the window: the lens there is the
    // same as anywhere, its right half past the end.
    const live = new TimeAxis();
    live.setRecording(0, 0);
    live.setLive(true);
    live.extendRecording(600, frames(600));
    live.setPlayhead(600);
    live.setZoom(4);
    const edge = live.focus;
    check('zoom 4 at the live edge: the focus stays at the end of the window',
        near(live.map(edge, edge), edge) && Math.abs(edge - live.viewEnd) < 0.05, `focus ${edge.toFixed(3)}, end ${live.viewEnd.toFixed(3)}`);
    check('zoom 4 at the live edge: the window start, a lens width back, does not move',
        near(live.map(live.viewStart, edge), live.viewStart));
    let increasing = true;
    for (let t = live.viewStart; t < live.viewEnd; t += 0.5) {
        if (!(live.map(t + 0.5, edge) > live.map(t, edge))) { increasing = false; }
    }
    check('zoom 4 at the live edge: time keeps its order across the window', increasing);
}

{   // the window follows the width of the screen
    const axis = new TimeAxis();
    axis.setRecording(600, frames(600));
    axis.setPlotWidth(500);
    check('a plot half as wide shows a minute', near(axis.viewSpan, 60) && near(axis.windowSeconds, 60), view(axis));
    axis.setPlotWidth(2000);
    check('a plot twice as wide shows four minutes', near(axis.viewSpan, 240), view(axis));
    axis.setPlotWidth(340);
    check('there is no lower limit', near(axis.viewSpan, 340 * TIME_SECONDS_PER_PIXEL), view(axis));
    axis.setPlotWidth(20000);
    check('and no upper limit; a recording shorter than the window fills the left of it',
        near(axis.viewSpan, 2400) && axis.viewStart === 0, view(axis));
    axis.setPlotWidth(0);
    axis.setPlotWidth(-5);
    check('a width of nothing (a hidden chart) is ignored', near(axis.viewSpan, 2400));

    // The playhead stays in view when the window shrinks around it.
    axis.setPlotWidth(1000);
    axis.setPlayhead(100);                        // window [0, 120]
    axis.setPlotWidth(250);                       // 30 s
    check('shrinking: the playhead is still in the window',
        axis.playhead >= axis.viewStart && axis.playhead <= axis.viewEnd, `${view(axis)} playhead ${axis.playhead.toFixed(1)}`);

    // Live: the end stays in view, the window grows into the past.
    const live = new TimeAxis();
    live.setRecording(0, 0);
    live.setLive(true);
    live.extendRecording(500, frames(500));
    live.setPlotWidth(500);
    check('live, narrower: the newest minute', near(live.viewStart, 440) && near(live.viewEnd, 500), view(live));
    live.setPlotWidth(1500);
    check('live, wider: the newest three minutes', near(live.viewStart, 320) && near(live.viewEnd, 500), view(live));
}

{   // the time shown at the cursor
    const axis = new TimeAxis();
    axis.setRecording(60, frames(60));
    check('from the beginning', axis.shownTime(10) === 10);
    axis.setFromHead(true);
    check('from the head', Math.abs(axis.shownTime(10) + 50) < 2 * FRAME_DURATION, axis.shownTime(10).toFixed(3));
    axis.setPlayhead(20);
    check('from the head, wherever the playhead is', Math.abs(axis.shownTime(10) + 50) < 2 * FRAME_DURATION);
    check('the head itself is 0', axis.shownTime(axis.snap(60)) === 0);
}

process.exit(failures ? 1 : 0);
