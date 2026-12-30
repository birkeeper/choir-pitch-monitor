// The two bands of the minimised view: the ensemble's drift above and its spread below, each coloured
// along time by its value (green, yellow, red, on the thresholds of the ensemble chart). Like the
// charts it follows the shared time axis -- the live edge, the playhead, the cursor -- but with a
// linear time scale: no fisheye in a strip this thin.
//
// The strip may be turned a quarter anticlockwise (the narrow-window layout). The canvas then lies
// on its side, so its size is taken from clientWidth and clientHeight (its own, untransformed box;
// getBoundingClientRect would give the turned one), and a pointer's place along it is worked out
// from the screen position rather than offsetX.
//
// In the large layout the bands are high enough for a white line over the colours: the value itself,
// on a vertical scale of its own for each band.

import {
    DRIFT_YELLOW, DRIFT_RED, SPREAD_YELLOW, SPREAD_RED, FRAME_DURATION,
    DRIFT_PLOT_MIN, DRIFT_PLOT_MAX, SPREAD_PLOT_MIN, SPREAD_PLOT_MAX,
} from '../constants.js';
import { COLORS, traceColor, latestIndex } from './time-chart.js';

const BANDS = [
    // min and max: the range of the line, in cents, as on the charts of the page. Beyond it the line
    // stays at the edge.
    { key: 'keyDrift', yellow: DRIFT_YELLOW, red: DRIFT_RED, min: DRIFT_PLOT_MIN, max: DRIFT_PLOT_MAX },
    { key: 'spread', yellow: SPREAD_YELLOW, red: SPREAD_RED, min: SPREAD_PLOT_MIN, max: SPREAD_PLOT_MAX },
];
const LINE = '#fff';
const LINE_WIDTH = 2.5;                    // px; the layout may ask for a wider one (the zoomed view)
const LINE_EDGE = 'rgba(0, 0, 0, 0.55)';   // around the line, which would be lost on yellow without it
const LINE_EDGE_MAX = 10;                  // px the edge adds at most, over both sides; else the line's width
const ZERO_LINE = 'rgba(0, 0, 0, 0.45)';   // no drift
const EMPTY = 'rgba(255, 255, 255, 0.06)'; // where a band has no value
const CURSOR = 'rgba(0, 0, 0, 0.85)';      // dark, to stand out on the coloured bands and from the playhead
const TAP_SLOP = 8;                       // px a finger may move and still count as a tap
const TOUCH_CURSOR_HOLD_MS = 3000;        // how long the cursor stays after a finger is lifted

export class MiniStrip {
    #canvas;
    #axis;
    #layout;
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
     * @param {()=>{turned:boolean, gap:number, lines:boolean, lineWidth?:number}} layout whether the
     *     strip is turned a quarter anticlockwise, the pixels between the bands, whether to draw the
     *     lines and how wide
     */
    constructor(canvas, axis, onSeek, layout) {
        this.#canvas = canvas;
        this.#axis = axis;
        this.#layout = layout;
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
        return this.#layout().turned ? box.bottom - event.clientY : event.clientX - box.left;
    }

    /** The time at a pixel along the strip; null past the end of the recording. */
    #timeAt(x) {
        const axis = this.#axis;
        if (axis.duration <= 0 || this.#width <= 0) { return null; }
        const time = axis.timeAtFraction(x / this.#width);
        return time <= axis.duration ? time : null;
    }

    /**
     * As on the charts. A mouse or pen hovers the cursor and a click seeks; dragging pans the window,
     * and the click that ends a drag does not seek. One finger scrubs the cursor, which stays a moment
     * after it is lifted, and a tap seeks; two fingers dragging along the strip pan the window. Nothing
     * pans while the window follows the playhead or the live edge (see TimeAxis.canPan).
     */
    #listen(onSeek) {
        const canvas = this.#canvas;
        const axis = this.#axis;
        const fingers = new Map(); // pointerId -> place along the strip of each finger that is down
        let press = null;    // {id, x, viewStart, moved}: the mouse button or the first finger
        let panning = null;  // {x, viewStart}: the midpoint of two fingers when they went down
        let dragged = false; // the last mouse press was a drag: its click must not seek
        let lastPointerType = 'mouse'; // of the latest pointerdown: Safari's click has no pointerType
        const isTouch = (event) => event.pointerType === 'touch';
        const midpoint = () => [...fingers.values()].reduce((sum, x) => sum + x, 0) / fingers.size;
        const panTo = (x, from) => {
            if (this.#width <= 0) { return; }
            axis.setCursor(null);
            axis.panBy(from.viewStart + ((from.x - x) / this.#width) * axis.viewSpan - axis.viewStart);
        };

        canvas.addEventListener('pointerdown', (event) => {
            lastPointerType = event.pointerType;
            dragged = false;
            if (event.pointerType === 'mouse' && event.button !== 0) { return; }
            const x = this.#along(event);
            if (isTouch(event)) {
                fingers.set(event.pointerId, x);
                canvas.setPointerCapture(event.pointerId);
                if (fingers.size === 2 && axis.canPan) {
                    // The second finger turns the touch into a pan, not a tap or a scrub.
                    if (press) { press.moved = true; }
                    panning = { x: midpoint(), viewStart: axis.viewStart };
                    axis.setCursor(null);
                } else if (fingers.size === 1) {
                    press = { id: event.pointerId, x, moved: false };
                    axis.setCursor(this.#timeAt(x));
                }
                return;
            }
            if (!axis.canPan) { return; }
            press = { id: event.pointerId, x, viewStart: axis.viewStart, moved: false };
            canvas.setPointerCapture(event.pointerId);
        });
        canvas.addEventListener('pointermove', (event) => {
            const x = this.#along(event);
            if (isTouch(event)) {
                if (!fingers.has(event.pointerId)) { return; }
                fingers.set(event.pointerId, x);
                if (panning) { panTo(midpoint(), panning); return; }
                if (press?.id !== event.pointerId) { return; }
                if (Math.abs(x - press.x) > TAP_SLOP) { press.moved = true; }
                axis.setCursor(this.#timeAt(x));
                return;
            }
            if (press?.id === event.pointerId) {
                if (Math.abs(x - press.x) > TAP_SLOP) { press.moved = true; }
                if (press.moved) {
                    dragged = true;
                    panTo(x, press);
                    return;
                }
            }
            axis.setCursor(this.#timeAt(x));
        });
        canvas.addEventListener('pointerleave', (event) => {
            if (!isTouch(event)) { axis.setCursor(null); }
        });
        canvas.addEventListener('click', (event) => {
            // A touch is handled by the pointer events.
            if (lastPointerType === 'touch' || dragged) { return; }
            const time = this.#timeAt(this.#along(event));
            if (time !== null) { onSeek(time); }
        });
        const lift = (event, cancelled) => {
            if (!isTouch(event)) {
                if (press?.id === event.pointerId) { press = null; }
                return;
            }
            if (!fingers.delete(event.pointerId)) { return; }
            if (panning) {
                // The finger left behind must not seek or scrub when it is lifted in turn.
                if (fingers.size < 2) { panning = null; }
                if (press) { press.moved = true; }
            }
            if (press?.id !== event.pointerId) {
                if (fingers.size === 0) { press = null; }
                return;
            }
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

    /** The top of each band, and their height. */
    #bands() {
        const { gap } = this.#layout();
        const height = Math.max(0, (this.#height - gap) / 2);
        return { tops: BANDS.map((_, index) => index * (height + gap)), height };
    }

    /**
     * The bands into the background canvas: one column of colour per pixel along the strip, and the
     * lines over them where the layout has them.
     */
    #render() {
        const axis = this.#axis;
        this.#viewStart = axis.viewStart;
        this.#span = axis.viewSpan;
        this.#duration = axis.duration;
        if (this.#width <= 0 || this.#height <= 0) { return; }
        const context = this.#background.getContext('2d');
        context.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
        context.clearRect(0, 0, this.#width, this.#height);
        const { tops, height: bandHeight } = this.#bands();
        const { lines } = this.#layout();
        BANDS.forEach((band, index) => {
            const top = tops[index];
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
            if (lines) { this.#renderLine(context, band, top, bandHeight); }
        });
    }

    /** The value of a band as a line over its colours, broken where there is no value. */
    #renderLine(context, band, top, height) {
        const { time } = this.#data;
        const values = this.#data[band.key];
        // From the fit before the window to the one after it, so that the line reaches both edges.
        const first = Math.max(0, latestIndex(time, this.#viewStart));
        const last = Math.min(time.length - 1, latestIndex(time, this.#viewStart + this.#span) + 1);
        const { min, max } = band;
        const lineWidth = this.#layout().lineWidth ?? LINE_WIDTH;
        const edgeWidth = lineWidth + Math.min(lineWidth, LINE_EDGE_MAX);
        const scale = lineWidth / LINE_WIDTH;       // of the zero line and its dashes
        const inset = edgeWidth / 2;
        const y = (value) => top + inset
            + ((max - Math.min(max, Math.max(min, value))) / (max - min)) * (height - 2 * inset);

        context.save();
        context.beginPath();
        context.rect(0, top, this.#width, height);
        context.clip();
        if (min < 0 && max > 0) {
            context.strokeStyle = ZERO_LINE;
            context.lineWidth = scale;
            context.setLineDash([4 * scale, 4 * scale]);
            context.beginPath();
            context.moveTo(0, y(0));
            context.lineTo(this.#width, y(0));
            context.stroke();
            context.setLineDash([]);
        }
        context.beginPath();
        let drawing = false;
        for (let i = first; i <= last; i++) {
            if (!Number.isFinite(values[i])) { drawing = false; continue; }
            if (drawing) {
                context.lineTo(this.#x(time[i]), y(values[i]));
            } else {
                context.moveTo(this.#x(time[i]), y(values[i]));
                drawing = true;
            }
        }
        // The latest value holds until the next fit, as its colour does.
        if (drawing && last === time.length - 1) {
            context.lineTo(this.#x(this.#duration), y(values[last]));
        }
        context.lineJoin = 'round';
        context.strokeStyle = LINE_EDGE;
        context.lineWidth = edgeWidth;
        context.stroke();
        context.strokeStyle = LINE;
        context.lineWidth = lineWidth;
        context.stroke();
        context.restore();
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
        const { tops, height } = this.#bands();
        const across = (seconds, color, width) => {
            const x = this.#x(seconds);
            if (x < 0 || x > this.#width) { return; }
            context.strokeStyle = color;
            context.lineWidth = width;
            context.beginPath();
            // Over the bands only: the large layout has a value between them.
            for (const top of tops) {
                context.moveTo(x, top);
                context.lineTo(x, top + height);
            }
            context.stroke();
        };
        // The playhead and the cursor grow with the line, less than in step with it.
        const marker = Math.sqrt((this.#layout().lineWidth ?? LINE_WIDTH) / LINE_WIDTH);
        across(this.#axis.playhead, COLORS.playhead, 1.5 * marker);
        const frame = this.#axis.cursorFrame;
        if (frame !== null) { across(frame * FRAME_DURATION, CURSOR, 2 * marker); }
    }
}
