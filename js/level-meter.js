// A monochrome level meter on a canvas: one bar per channel, in dBFS.
//
// Each bar shows the current peak level, and a thin marker shows the highest level since the last
// reset. When the meter is switched off the bars drop to nothing but the markers stay, so the
// maximum of a finished session or take can still be read.

const DB_MIN = -60;
const DB_MAX = 0;
const BAR_HEIGHT = 9;
const BAR_GAP = 3;
const SCALE_HEIGHT = 16;
const LABEL_WIDTH = 14;      // room for the L and R labels
const RIGHT_PADDING = 10;    // room for the last scale label
const TICKS = [-60, -48, -36, -24, -12, 0];
const FALL_DB_PER_SECOND = 40;

export class LevelMeter {
    #canvas;
    #channels = 1;
    #shown = [DB_MIN];       // dB, with the fall-back applied
    #maxima = [DB_MIN];
    #lastUpdate = 0;

    constructor(canvas) {
        this.#canvas = canvas;
        this.#layout();
        new ResizeObserver(() => this.#draw()).observe(canvas);
    }

    /** One bar for 1, two for 2 or more. */
    setChannels(count) {
        this.#channels = count >= 2 ? 2 : 1;
        this.#shown = new Array(this.#channels).fill(DB_MIN);
        this.#maxima = new Array(this.#channels).fill(DB_MIN);
        this.#layout();
        this.#draw();
    }

    /** Forget the maxima, for a new session or take. */
    resetMaxima() {
        this.#maxima = new Array(this.#channels).fill(DB_MIN);
        this.#draw();
    }

    /** Drop the current levels to nothing, keeping the maxima. */
    clearLevels() {
        this.#shown = new Array(this.#channels).fill(DB_MIN);
        this.#lastUpdate = 0;
        this.#draw();
    }

    /** @param {number[]} peaks linear sample peaks, one per channel, since the last call */
    update(peaks) {
        const now = performance.now();
        const fall = this.#lastUpdate ? (FALL_DB_PER_SECOND * (now - this.#lastUpdate)) / 1000 : 0;
        this.#lastUpdate = now;
        for (let channel = 0; channel < this.#channels; channel++) {
            const peak = peaks[channel] ?? 0;
            const db = peak > 0 ? Math.max(DB_MIN, 20 * Math.log10(peak)) : DB_MIN;
            this.#shown[channel] = Math.max(db, this.#shown[channel] - fall);
            this.#maxima[channel] = Math.max(this.#maxima[channel], db);
        }
        this.#draw();
    }

    #layout() {
        const height = this.#channels * (BAR_HEIGHT + BAR_GAP) + SCALE_HEIGHT;
        this.#canvas.style.height = `${height}px`;
    }

    #draw() {
        const canvas = this.#canvas;
        const box = canvas.getBoundingClientRect();
        const ratio = window.devicePixelRatio || 1;
        const width = Math.round(box.width * ratio);
        const height = Math.round(box.height * ratio);
        if (width === 0 || height === 0) { return; }
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        const context = canvas.getContext('2d');
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, box.width, box.height);

        const colour = getComputedStyle(canvas).color;
        const left = this.#channels > 1 ? LABEL_WIDTH : 0;
        const right = box.width - RIGHT_PADDING;
        const x = (db) => left + ((db - DB_MIN) / (DB_MAX - DB_MIN)) * (right - left);

        context.fillStyle = colour;
        context.font = '10px sans-serif';
        context.textBaseline = 'middle';
        context.textAlign = 'left';
        for (let channel = 0; channel < this.#channels; channel++) {
            const y = channel * (BAR_HEIGHT + BAR_GAP);
            context.globalAlpha = 0.15;
            context.fillRect(left, y, right - left, BAR_HEIGHT);
            context.globalAlpha = 0.8;
            context.fillRect(left, y, x(this.#shown[channel]) - left, BAR_HEIGHT);
            if (this.#maxima[channel] > DB_MIN) {
                context.globalAlpha = 1;
                context.fillRect(x(this.#maxima[channel]) - 1, y - 1, 2, BAR_HEIGHT + 2);
            }
            if (this.#channels > 1) {
                context.globalAlpha = 0.8;
                context.fillText(channel === 0 ? 'L' : 'R', 0, y + BAR_HEIGHT / 2);
            }
        }

        const scaleTop = this.#channels * (BAR_HEIGHT + BAR_GAP);
        context.globalAlpha = 0.6;
        context.textAlign = 'center';
        for (const tick of TICKS) {
            context.fillRect(x(tick) - 0.5, scaleTop - 2, 1, 3);
            // The label of the lowest tick would sit half outside the canvas.
            if (tick > DB_MIN) { context.fillText(String(tick), x(tick), scaleTop + 9); }
        }
        context.globalAlpha = 1;
    }
}
