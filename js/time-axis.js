// The time axis shared by the charts: the recording's length, the fisheye zoom, the playhead and the
// cursor. One TimeAxis serves every chart, so that they stay aligned and the cursor in one is the
// cursor in all of them.
//
// Playhead and cursor are held at frame resolution: whatever time they are given is moved to the
// nearest analysis frame, the finest step the data has.

import { FRAME_DURATION, FISHEYE_D_MAX, FISHEYE_DEMAGNIFICATION_WIDTH } from '../constants.js';
import { fisheye } from './fisheye.js';

export class TimeAxis {
    #duration = 0;       // s
    #frames = 0;
    #zoom = 1;           // fisheye magnification at the focus; 1 is a linear axis
    #playhead = 0;       // s, on the frame grid
    #cursor = null;      // s, on the frame grid; null while the pointer is not over a chart
    #holdTimer = null;   // pending release of a cursor left behind by a lifted finger
    #listeners = [];
    #lens = new fisheye(FISHEYE_D_MAX, 0, FISHEYE_DEMAGNIFICATION_WIDTH, 'continuous');

    get duration() { return this.#duration; }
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
        this.#lens.rangeX([0, duration]);
        this.#frames = frames;
        this.#playhead = 0;
        this.#cursor = null;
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

    /** The time at a fraction of the linear axis. */
    timeAtFraction(fraction) {
        return Math.min(this.#duration, Math.max(0, fraction * this.#duration));
    }

    /**
     * Distance from the focus to the edge of the lens on the side of `delta` (seconds from the
     * focus): D_max, or the distance to the end of the recording if that is nearer.
     */
    #reach(delta, focus) {
        return Math.min(FISHEYE_D_MAX, delta >= 0 ? this.#duration - focus : focus);
    }

    /** The normalised distance from the focus, or null if the lens leaves the time alone (no zoom, or outside it). */
    #lensDistance(seconds, focus) {
        const delta = seconds - focus;
        const reach = this.#reach(delta, focus);
        if (this.#zoom <= 1 || reach <= 0 || Math.abs(delta) >= reach) { return null; }
        return Math.abs(delta) / reach;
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
