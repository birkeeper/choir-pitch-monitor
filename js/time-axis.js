// The time axis shared by the charts: the recording's length, the fisheye zoom, the playhead and the
// cursor. One TimeAxis serves every chart, so that they stay aligned and the cursor in one is the
// cursor in all of them.
//
// The axis shows a window of the recording, always the same length for a given screen: the plot's
// width in pixels times TIME_SECONDS_PER_PIXEL (see setPlotWidth). The scale does not depend on the
// length of the recording: a recording shorter than the window fills the left of it and the rest
// stays empty. The window follows the live edge while the microphone is being analysed (setLive),
// and otherwise the playhead: it stays put while the playhead is inside it, and moves on a page at a
// time, with the playhead near its left edge, when the playhead leaves it.
//
// Playhead and cursor are held at frame resolution: whatever time they are given is moved to the
// nearest analysis frame, the finest step the data has.

import {
    FRAME_DURATION, FISHEYE_D_MAX, FISHEYE_DEMAGNIFICATION_WIDTH, TIME_SECONDS_PER_PIXEL,
    TIME_DEFAULT_PLOT_WIDTH,
} from '../constants.js';
import { fisheye } from './fisheye.js';

export class TimeAxis {
    #duration = 0;       // s, the whole recording
    #viewStart = 0;      // s, the window on show
    #viewEnd = 0;
    #fromHead = false;   // see setFromHead
    #live = false;       // the window follows the end of a growing recording
    #playing = false;    // the audio is playing: the window follows the playhead
    #plotWidth = TIME_DEFAULT_PLOT_WIDTH;   // px, which sets how long the window is
    #frames = 0;
    #zoom = 1;           // fisheye magnification at the focus; 1 is a linear axis
    #playhead = 0;       // s, on the frame grid
    #cursor = null;      // s, on the frame grid; null while the pointer is not over a chart
    #holdTimer = null;   // pending release of a cursor left behind by a lifted finger
    #listeners = [];
    #lens = new fisheye(FISHEYE_D_MAX, 0, FISHEYE_DEMAGNIFICATION_WIDTH, 'continuous');

    get duration() { return this.#duration; }
    /** The window on show, in seconds of the recording. */
    get viewStart() { return this.#viewStart; }
    get viewEnd() { return this.#viewEnd; }
    get viewSpan() { return this.#viewEnd - this.#viewStart; }

    /** Seconds the window covers: the plot's width times TIME_SECONDS_PER_PIXEL. */
    get windowSeconds() { return this.#plotWidth * TIME_SECONDS_PER_PIXEL; }

    /**
     * The width of the charts' plot area, in pixels. A wider plot shows a longer window. The window
     * keeps its place: the end of a live recording stays in view, and so does the playhead.
     */
    setPlotWidth(pixels) {
        if (!(pixels > 0) || pixels === this.#plotWidth) { return; }
        this.#plotWidth = pixels;
        if (this.#live) {
            this.#setView(this.#duration - this.windowSeconds);
        } else {
            this.#setView(this.#viewStart);
            this.#followPlayhead();
        }
        this.#notify();
    }
    get frames() { return this.#frames; }
    get zoom() { return this.#zoom; }
    get playhead() { return this.#playhead; }
    get cursor() { return this.#cursor; }

    /** Frame number of the cursor, or null. */
    get cursorFrame() {
        return this.#cursor === null ? null : Math.round(this.#cursor / FRAME_DURATION);
    }

    /** The time the fisheye is centred on: the cursor while there is one, else the playhead. */
    get focus() { return this.#cursor ?? this.#playhead; }

    /** Call `listener` whenever anything about the axis changes. */
    subscribe(listener) { this.#listeners.push(listener); }

    #notify() { for (const listener of this.#listeners) { listener(); } }

    /** A new recording (or none, with 0 frames). */
    setRecording(duration, frames) {
        this.#duration = duration;
        this.#frames = frames;
        this.#playhead = 0;
        this.#cursor = null;
        this.#setView(0);
        this.#notify();
    }

    /** Put the window at `start`, as far as the recording allows, and point the lens at it. */
    #setView(start) {
        const span = this.windowSeconds;
        const first = Math.min(Math.max(0, start), Math.max(0, this.#duration - span));
        this.#viewStart = first;
        this.#viewEnd = first + span;
    }

    /** Move the window on a page if the playhead has left it (or is about to). */
    #followPlayhead() {
        const span = this.windowSeconds;
        if (this.#playhead >= this.#viewStart && this.#playhead <= this.#viewEnd - 0.05 * span) { return; }
        this.#setView(this.#playhead - 0.1 * span);
    }

    /** While true, the window shows the end of the recording as it grows. */
    setLive(live) { this.#live = live; }

    /** Whether the time at the cursor is counted from the head (the end) rather than the beginning. */
    setFromHead(fromHead) {
        if (fromHead === this.#fromHead) { return; }
        this.#fromHead = fromHead;
        this.#notify();
    }

    /** A time as it is shown at the cursor: from the beginning, or from the head and so negative. */
    shownTime(seconds) { return this.#fromHead ? seconds - this.snap(this.#duration) : seconds; }

    /** Whether the audio is playing. */
    setPlaying(playing) { this.#playing = playing; }

    /** The window can be panned by the user only while it is not following anything. */
    get canPan() { return !this.#playing && !this.#live && this.#duration > 0; }

    /** Move the window by `seconds`, as far as the recording allows. The playhead stays where it is. */
    panBy(seconds) {
        if (!this.canPan) { return; }
        const before = this.#viewStart;
        this.#setView(before + seconds);
        if (this.#viewStart !== before) { this.#notify(); }
    }

    /**
     * A recording that has grown (a take being recorded): a new length, with the playhead and the
     * cursor where they were.
     */
    extendRecording(duration, frames) {
        this.#duration = duration;
        this.#frames = frames;
        if (this.#live) {
            this.#setView(duration - this.windowSeconds);
        } else {
            this.#followPlayhead();
        }
        this.#notify();
    }

    /** Fisheye magnification at the focus; 1 is a linear axis. */
    setZoom(magnification) {
        if (magnification === this.#zoom) { return; }
        this.#zoom = magnification;
        this.#lens.focusMagnification(magnification);
        this.#notify();
    }

    setPlayhead(seconds) {
        const snapped = this.snap(seconds);
        if (snapped === this.#playhead) { return; }
        this.#playhead = snapped;
        if (!this.#live) { this.#followPlayhead(); }
        this.#notify();
    }

    /** @param {number|null} seconds null when the pointer leaves */
    setCursor(seconds) {
        this.#cancelHold();
        const snapped = seconds === null || this.#frames === 0 ? null : this.snap(seconds);
        if (snapped === this.#cursor) { return; }
        this.#cursor = snapped;
        this.#notify();
    }

    /**
     * Keep the cursor for `ms` more, then remove it. For a finger that has been lifted: the cursor
     * stays long enough to read, but does not hold the fisheye away from the playhead for good.
     * Any `setCursor` (a new touch, the mouse) cancels the release.
     */
    releaseCursorAfter(ms) {
        this.#cancelHold();
        if (this.#cursor === null) { return; }
        this.#holdTimer = setTimeout(() => {
            this.#holdTimer = null;
            this.setCursor(null);
        }, ms);
    }

    /** Remove a cursor that is only being held after a touch; leaves a live (hovering) one alone. */
    clearHeldCursor() {
        if (this.#holdTimer === null) { return; }
        this.setCursor(null);
    }

    #cancelHold() {
        if (this.#holdTimer === null) { return; }
        clearTimeout(this.#holdTimer);
        this.#holdTimer = null;
    }

    /** The time of the nearest frame. */
    snap(seconds) {
        if (this.#frames === 0) { return 0; }
        const frame = Math.min(this.#frames - 1, Math.max(0, Math.round(seconds / FRAME_DURATION)));
        return frame * FRAME_DURATION;
    }

    /** The time at a fraction of the linear axis (of the window on show). */
    timeAtFraction(fraction) {
        return this.#viewStart + Math.min(1, Math.max(0, fraction)) * this.viewSpan;
    }

    /**
     * The normalised distance from the focus, or null if the lens leaves the time alone (no zoom, or
     * outside it). The lens reaches D_max to both sides of the focus, wherever the focus is: near the
     * edge of the window or the end of the recording it runs on past the edge, so that the
     * magnification stays symmetrical around the focus. The part past the edge is simply not shown.
     */
    #lensDistance(seconds, focus) {
        const delta = seconds - focus;
        if (this.#zoom <= 1 || Math.abs(delta) >= FISHEYE_D_MAX) { return null; }
        return Math.abs(delta) / FISHEYE_D_MAX;
    }

    /**
     * Where the fisheye puts a time, as a time on the linear axis (see fisheye.js). The focus and the
     * lens edges stay where they are, and the slope is 1 at the edges, so the lens blends into the
     * rest of the axis without a kink.
     *
     * @param {number} seconds
     * @param {number} focus the focus the chart was last drawn with
     */
    map(seconds, focus) {
        if (this.#lensDistance(seconds, focus) === null) { return seconds; }
        this.#lens.focus(focus);
        return this.#lens.fisheye(seconds);
    }

    /** The inverse of `map`: the time that the fisheye puts at `mapped` on the linear axis. */
    unmap(mapped, focus) {
        // The lens edges stay in place, so the same distance test works on the mapped time.
        if (this.#lensDistance(mapped, focus) === null) { return mapped; }
        this.#lens.focus(focus);
        return this.#lens.fisheyeInverse(mapped);
    }

    /** How much the fisheye stretches the axis at a time (the slope of `map`). 1 outside the lens. */
    magnification(seconds, focus) {
        const x = this.#lensDistance(seconds, focus);
        return x === null ? 1 : this.#lens.fisheyeDerivative(x);
    }
}
