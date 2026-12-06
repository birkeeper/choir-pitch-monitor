// Analysis of a microphone stream while it is being recorded.
//
// Audio arrives in blocks at the device's rate, interleaved if it has several channels. Each block is
// averaged to mono and resampled to 22050 Hz, and appended to a buffer. The model takes fixed windows
// (see salience-model.js) and a frame is only reliable once WINDOW_TRIM_FRAMES later frames exist, so
// the frames that are final are all but the newest 15. Whenever enough of them have piled up, the
// model is run on the window around them and they are sent on; if inference is slower than the audio,
// more pile up and the next window takes more, up to what one window holds. The windows are placed
// exactly as salience-model.js places them for a file, so a recording analysed live and the same
// recording analysed as a file give the same salience.
//
// The buffer only keeps the audio a later window can still need.

import { Resampler } from './resampler.js';
import {
    SAMPLE_RATE, HOP_LENGTH, WINDOW_TRIM_FRAMES, LIVE_MIN_STRIDE_FRAMES,
} from '../constants.js';

export class LiveAnalyser {
    #model;
    #post;
    #resampler;
    #channels;
    #buffer = new Float32Array(1 << 18);
    #length = 0;            // samples held
    #base = 0;              // absolute sample index of #buffer[0]
    #total = 0;             // samples received, absolute
    #emitted = 0;           // frames sent so far
    #stopping = false;
    #pumping = null;        // the running pump, if any
    #dead = false;

    /**
     * @param {import('./salience-model.js').SalienceModel|null} model may be set later; nothing is
     *   analysed until it is
     * @param {(message:object, transfer?:Transferable[])=>void} post
     */
    constructor(model, post, inputRate, channels) {
        this.#model = model;
        this.#post = post;
        this.#channels = channels;
        this.#resampler = new Resampler(inputRate, SAMPLE_RATE);
    }

    setModel(model) { this.#model = model; }

    /** Frames sent so far. */
    get emitted() { return this.#emitted; }

    /** Samples received at 22050 Hz. */
    get totalSamples() { return this.#total; }

    /** Stop analysing without sending anything more. */
    abort() { this.#dead = true; }

    /** @param {Float32Array} block interleaved, at the input rate */
    push(block) {
        if (this.#dead) { return; }
        const channels = this.#channels;
        const frames = Math.floor(block.length / channels);
        let mono = block;
        if (channels > 1) {
            mono = new Float32Array(frames);
            for (let i = 0; i < frames; i++) {
                let sum = 0;
                for (let channel = 0; channel < channels; channel++) { sum += block[i * channels + channel]; }
                mono[i] = sum / channels;
            }
        }
        this.#append(this.#resampler.process(mono));
    }

    #append(samples) {
        if (samples.length === 0) { return; }
        if (this.#length + samples.length > this.#buffer.length) { this.#makeRoom(samples.length); }
        this.#buffer.set(samples, this.#length);
        this.#length += samples.length;
        this.#total += samples.length;
    }

    /** Drop what no window will need again, and grow if that is not enough. */
    #makeRoom(extra) {
        const needFrom = Math.max(0, this.#emitted - WINDOW_TRIM_FRAMES) * HOP_LENGTH;
        const drop = Math.min(this.#length, Math.max(0, needFrom - this.#base));
        if (drop > 0) {
            this.#buffer.copyWithin(0, drop, this.#length);
            this.#length -= drop;
            this.#base += drop;
        }
        if (this.#length + extra > this.#buffer.length) {
            const grown = new Float32Array(Math.max(this.#buffer.length * 2, this.#length + extra));
            grown.set(this.#buffer.subarray(0, this.#length));
            this.#buffer = grown;
        }
    }

    /** Analyse whatever is ready, if nothing is being analysed already. */
    kick() {
        if (this.#pumping || this.#dead || !this.#model) { return this.#pumping; }
        this.#pumping = this.#pump().finally(() => { this.#pumping = null; });
        return this.#pumping;
    }

    /**
     * No more audio: analyse the rest, the tail padded with silence as for a file.
     * @returns {Promise<{frames:number, samples:number}>}
     */
    async finish() {
        this.#append(this.#resampler.flush());
        this.#stopping = true;
        // A pump already running may have decided before the last audio arrived; run until it is done.
        while (!this.#dead && this.#model) {
            await this.kick();
            if (this.#emitted >= this.#finalFrames()) { break; }
        }
        return { frames: this.#finalFrames(), samples: this.#total };
    }

    #finalFrames() { return Math.ceil(this.#total / HOP_LENGTH); }

    /** The frame before which every frame is final. */
    #finalEnd() {
        if (this.#stopping) { return this.#finalFrames(); }
        return Math.max(0, Math.floor(this.#total / HOP_LENGTH) - WINDOW_TRIM_FRAMES);
    }

    async #pump() {
        const model = this.#model;
        const usable = model.usableFrames;
        while (!this.#dead) {
            const end = this.#finalEnd();
            const pending = end - this.#emitted;
            if (pending <= 0) { return; }
            if (!this.#stopping && pending < LIVE_MIN_STRIDE_FRAMES) { return; }

            const start = this.#emitted;
            const count = Math.min(pending, usable);
            const firstFrame = Math.max(0, start - WINDOW_TRIM_FRAMES);
            const from = firstFrame * HOP_LENGTH;

            const window = new Float32Array(model.windowSamples);
            const available = Math.max(0, Math.min(window.length, this.#base + this.#length - from));
            if (available > 0) {
                const at = from - this.#base;
                window.set(this.#buffer.subarray(at, at + available));
            }

            const values = await model.inferWindow(window);
            if (this.#dead) { return; }

            const bins = model.bins;
            const offset = start - firstFrame;
            const salience = values.slice(offset * bins, (offset + count) * bins);
            this.#emitted = start + count;
            this.#post({
                type: 'FRAMES',
                start,
                count,
                salience,
                backlog: this.#finalEnd() - this.#emitted,
            }, [salience.buffer]);
        }
    }
}
