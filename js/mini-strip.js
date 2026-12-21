// The two bands of the minimised view: the ensemble's drift above and its spread below, each coloured
// along time by its value (green, yellow, red, on the thresholds of the ensemble chart). Like the
// charts it follows the shared time axis -- the live edge, the playhead, the cursor -- but with a
// linear time scale: no fisheye in a strip this thin.
//
// The strip may be turned a quarter anticlockwise (the narrow-window layout). The canvas then lies
// on its side, so its size is taken from clientWidth and clientHeight (its own, untransformed box;
// getBoundingClientRect would give the turned one), and a pointer's place along it is worked out
// from the screen position rather than offsetX.

import { DRIFT_YELLOW, DRIFT_RED, SPREAD_YELLOW, SPREAD_RED, FRAME_DURATION } from '../constants.js';
import { COLORS, traceColor, latestIndex } from './time-chart.js';

const BANDS = [
    { key: 'keyDrift', yellow: DRIFT_YELLOW, red: DRIFT_RED },
    { key: 'spread', yellow: SPREAD_YELLOW, red: SPREAD_RED },
];
const BAND_GAP = 3;                       // px between the two bands
const EMPTY = 'rgba(255, 255, 255, 0.06)'; // where a band has no value
const CURSOR = 'rgba(0, 0, 0, 0.85)';      // dark, to stand out on the coloured bands and from the playhead
const TAP_SLOP = 8;                       // px a finger may move and still count as a tap
const TOUCH_CURSOR_HOLD_MS = 3000;        // how long the cursor stays after a finger is lifted

export class MiniStrip {
    #canvas;
    #axis;
    #turned;
    #data = null;
    #background = document.createElement('canvas');
    #width = 0;
    #height = 0;
    #ratio = 1;
    // What the background was last rendered with.
    #viewStart = 0;
    #span = 0;
    #duration = 0;

    /**
     * @param {HTMLCanvasElement} canvas
     * @param {import('./time-axis.js').TimeAxis} axis shared with the charts
     * @param {(seconds:number)=>void} onSeek called for a click or a tap
     * @param {()=>boolean} turned whether the strip is turned a quarter anticlockwise
     */
    constructor(canvas, axis, onSeek, turned) {
        this.#canvas = canvas;
        this.#axis = axis;
        this.#turned = turned;
        new ResizeObserver(() => this.#resize()).observe(canvas);
        axis.subscribe(() => this.#onAxisChange());
        this.#listen(onSeek);
    }

    /** The ensemble's fits ({time, keyDrift, spread}), or null to clear. */
    setData(data) {
        this.#data = data;
        this.#render();
        this.#draw();
    }

    /** Pixel along the strip (from its start, the controls' end) of a pointer event. */
    #along(event) {
        const box = this.#canvas.getBoundingClientRect();
        return this.#turned() ? box.bottom - event.clientY : event.clientX - box.left;
    }

    /** The time at a pixel along the strip; null past the end of the recording. */
    #timeAt(x) {
        const axis = this.#axis;
        if (axis.duration <= 0 || this.#width <= 0) { return null; }
        const time = axis.timeAtFraction(x / this.#width);
        return time <= axis.duration ? time : null;
    }

    /**
     * As on the charts: a mouse or pen hovers the cursor and a click seeks; a finger scrubs the
     * cursor, which stays a moment after it is lifted, and a tap seeks. The strip does not pan.
     */
    #listen(onSeek) {
        const canvas = this.#canvas;
        const axis = this.#axis;
        let press = null; // {id, x, moved} of the finger that is down
        let lastPointerType = 'mouse'; // of the latest pointerdown: Safari's click has no pointerType
        canvas.addEventListener('pointerdown', (event) => {
            lastPointerType = event.pointerType;
            if (event.pointerType !== 'touch') { return; }
            if (press) { return; }
            const x = this.#along(event);
            press = { id: event.pointerId, x, moved: false };
            canvas.setPointerCapture(event.pointerId);
            axis.setCursor(this.#timeAt(x));
        });
        canvas.addEventListener('pointermove', (event) => {
            const x = this.#along(event);
            if (event.pointerType !== 'touch') {
                axis.setCursor(this.#timeAt(x));
                return;
            }
            if (press?.id !== event.pointerId) { return; }
            if (Math.abs(x - press.x) > TAP_SLOP) { press.moved = true; }
            axis.setCursor(this.#timeAt(x));
        });
        canvas.addEventListener('pointerleave', (event) => {
            if (event.pointerType !== 'touch') { axis.setCursor(null); }
        });
        canvas.addEventListener('click', (event) => {
            // A touch is handled by the pointer events.
            if (lastPointerType === 'touch' || press) { return; }
            const time = this.#timeAt(this.#along(event));
            if (time !== null) { onSeek(time); }
        });
        const lift = (event, cancelled) => {
            if (press?.id !== event.pointerId) { return; }
            const tapped = !press.moved && !cancelled && axis.cursor !== null;
            press = null;
            if (tapped) { onSeek(axis.cursor); }
            axis.releaseCursorAfter(TOUCH_CURSOR_HOLD_MS);
        };
        canvas.addEventListener('pointerup', (event) => lift(event, false));
        canvas.addEventListener('pointercancel', (event) => lift(event, true));
    }

    #resize() {
        this.#width = this.#canvas.clientWidth;
        this.#height = this.#canvas.clientHeight;
        this.#ratio = window.devicePixelRatio || 1;
        for (const canvas of [this.#canvas, this.#background]) {
            canvas.width = Math.round(this.#width * this.#ratio);
            canvas.height = Math.round(this.#height * this.#ratio);
        }
        // Shown, the strip sets the length of the time window, as the charts do in the normal page.
        // Hidden (0 wide), it leaves it to them.
        if (this.#width > 0) { this.#axis.setPlotWidth(this.#width); }
        this.#render();
        this.#draw();
    }

    #onAxisChange() {
        const axis = this.#axis;
        if (axis.viewStart !== this.#viewStart || axis.viewSpan !== this.#span
            || axis.duration !== this.#duration) {
            this.#render();
        }
        this.#draw();
    }

    get #bandHeight() { return (this.#height - BAND_GAP) / 2; }

    /** The bands into the background canvas: one column of colour per pixel along the strip. */
    #render() {
        const axis = this.#axis;
        this.#viewStart = axis.viewStart;
        this.#span = axis.viewSpan;
        this.#duration = axis.duration;
        if (this.#width <= 0 || this.#height <= 0) { return; }
        const context = this.#background.getContext('2d');
        context.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
        context.clearRect(0, 0, this.#width, this.#height);
        const bandHeight = this.#bandHeight;
        BANDS.forEach((band, index) => {
            const top = index * (bandHeight + BAND_GAP);
            context.fillStyle = EMPTY;
            context.fillRect(0, top, this.#width, bandHeight);
            if (!this.#data || this.#duration <= 0 || this.#span <= 0) { return; }
            const { time } = this.#data;
            const values = this.#data[band.key];
            // Runs of pixels of one colour are filled at once.
            let runStart = 0;
            let runColor = null;
            const flush = (end) => {
                if (runColor) {
                    context.fillStyle = runColor;
                    context.fillRect(runStart, top, end - runStart, bandHeight);
                }
            };
            for (let x = 0; x < this.#width; x++) {
                const t = this.#viewStart + ((x + 0.5) / this.#width) * this.#span;
                let color = null;
                if (t <= this.#duration) {
                    const i = latestIndex(time, t);
                    if (i >= 0 && Number.isFinite(values[i])) { color = traceColor(band.yellow, band.red, values[i]); }
                }
                if (color !== runColor) {
                    flush(x);
                    runStart = x;
                    runColor = color;
                }
            }
            flush(this.#width);
        });
    }

    #x(seconds) { return ((seconds - this.#viewStart) / this.#span) * this.#width; }

    /** The bands, with the playhead and the cursor across them. */
    #draw() {
        const context = this.#canvas.getContext('2d');
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, this.#canvas.width, this.#canvas.height);
        if (this.#background.width === 0 || this.#background.height === 0) { return; }
        context.drawImage(this.#background, 0, 0);
        if (this.#duration <= 0 || this.#span <= 0) { return; }
        context.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
        const across = (seconds, color, width) => {
            const x = this.#x(seconds);
            if (x < 0 || x > this.#width) { return; }
            context.strokeStyle = color;
            context.lineWidth = width;
            context.beginPath();
            context.moveTo(x, 0);
            context.lineTo(x, this.#height);
            context.stroke();
        };
        across(this.#axis.playhead, COLORS.playhead, 1.5);
        const frame = this.#axis.cursorFrame;
        if (frame !== null) { across(frame * FRAME_DURATION, CURSOR, 2); }
    }
}
