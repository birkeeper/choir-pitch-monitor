// Turns the AudioData chunks of a MediaStreamTrackProcessor into the blocks the rest of the app takes:
// interleaved Float32 of `blockFrames` frames.
//
// Every chunk carries the time it was captured. When audio is lost on the way here, the chunks after
// it start later than the audio before them ended; that stretch is filled with silence, so that the
// take keeps its length and the charts stay on its timeline, and it is reported with the block it
// falls in.
//
// Each chunk is measured against the frames written so far: where it should start by the sample clock,
// plus the usual offset between that and its timestamp. The usual offset is a slow average, so that it
// follows the drift between the two clocks (a few parts per million, which adds up over a long take)
// but not the jitter of single timestamps.
//
// A chunk is held until the next one arrives, because one late timestamp is not enough: now and then
// a single chunk is stamped some 6 ms late while its audio is on time, and filling that with silence
// would cut a hole into the take. A real loss moves every chunk after it, so a gap is filled only when
// the held chunk and the next are both late by more than half a chunk, and by as much as they are on
// average.

const GAP_FRACTION = 0.5;
const MAX_GAP_SECONDS = 60;
// How fast the usual offset follows: a time constant of about 100 chunks (1 s in Chrome).
const OFFSET_SMOOTHING = 0.01;

export class CaptureAssembler {
    /**
     * @param {object} setup
     * @param {number} setup.channels channels of the blocks (1 or 2)
     * @param {number} setup.blockFrames frames in a block
     * @param {(block:Float32Array, gaps:{offset:number, frames:number}[])=>void} setup.onBlock
     *   gaps: where silence was put into this block (offset in frames) and how much
     */
    constructor({ channels, blockFrames, onBlock }) {
        this.channels = channels;
        this.blockFrames = blockFrames;
        this.onBlock = onBlock;
        this.rate = 0;
        /** Gaps filled so far and the frames of silence put in for them. */
        this.gapCount = 0;
        this.gapFrames = 0;
        this.#block = new Float32Array(channels * blockFrames);
        this.#peaks = new Array(channels).fill(0);
    }

    #block;
    #filled = 0;            // frames in #block
    #gaps = [];             // gaps that fall in #block
    #peaks;
    #held = null;           // the chunk waiting for the next: {planes, frames, timestamp}
    #written = 0;           // frames written so far, silence included
    #start = null;          // µs: the timestamp of the first chunk
    #offset = 0;            // µs: the usual lead of the timestamps over the sample clock
    #measured = 0;          // chunks the usual offset has been measured on

    /** Take one chunk. Its audio is copied, so the caller may close it at once. */
    push(data) {
        if (!this.rate) { this.rate = data.sampleRate; }
        const frames = data.numberOfFrames;
        const sourceChannels = data.numberOfChannels;
        // A mono chunk on stereo blocks fills both channels.
        const planes = [];
        for (let channel = 0; channel < this.channels; channel++) {
            const plane = new Float32Array(frames);
            data.copyTo(plane, { planeIndex: Math.min(channel, sourceChannels - 1), format: 'f32-planar' });
            planes.push(plane);
        }
        const next = { planes, frames, timestamp: data.timestamp };
        if (this.#held) { this.#release(next); }
        this.#held = next;
    }

    /** µs: how much later `timestamp` is than expected for audio that starts `frames` from now. */
    #lateness(timestamp, frames) {
        const expected = this.#start + ((this.#written + frames) / this.rate) * 1e6 + this.#offset;
        return timestamp - expected;
    }

    /** Write the held chunk, after silence for what was lost before it if `next` confirms the loss. */
    #release(next) {
        const held = this.#held;
        if (this.#start === null) { this.#start = held.timestamp; }
        const heldLate = this.#lateness(held.timestamp, 0);
        const nextLate = this.#lateness(next.timestamp, held.frames);
        const threshold = GAP_FRACTION * (held.frames / this.rate) * 1e6;
        if (heldLate > threshold && nextLate > threshold) {
            const late = Math.min((heldLate + nextLate) / 2 / 1e6, MAX_GAP_SECONDS);
            this.#silence(Math.round(late * this.rate));
        }
        // Follow the drift; the first chunks set the offset as their plain average.
        this.#measured++;
        const weight = Math.max(OFFSET_SMOOTHING, 1 / this.#measured);
        this.#offset += weight * this.#lateness(held.timestamp, 0);
        this.#write(held);
    }

    #write({ planes, frames }) {
        let done = 0;
        while (done < frames) {
            const take = Math.min(frames - done, this.blockFrames - this.#filled);
            for (let channel = 0; channel < this.channels; channel++) {
                const plane = planes[channel];
                let peak = this.#peaks[channel];
                for (let i = 0; i < take; i++) {
                    const value = plane[done + i];
                    this.#block[(this.#filled + i) * this.channels + channel] = value;
                    const magnitude = value < 0 ? -value : value;
                    if (magnitude > peak) { peak = magnitude; }
                }
                this.#peaks[channel] = peak;
            }
            this.#filled += take;
            this.#written += take;
            done += take;
            if (this.#filled === this.blockFrames) { this.#emit(); }
        }
    }

    #silence(frames) {
        this.gapCount++;
        this.gapFrames += frames;
        this.#gaps.push({ offset: this.#filled, frames });
        let left = frames;
        while (left > 0) {
            const take = Math.min(left, this.blockFrames - this.#filled);
            // The block is new or was filled with audio up to #filled; zero what the gap covers.
            this.#block.fill(0, this.#filled * this.channels, (this.#filled + take) * this.channels);
            this.#filled += take;
            this.#written += take;
            left -= take;
            if (this.#filled === this.blockFrames) { this.#emit(); }
        }
    }

    #emit() {
        const block = this.#block;
        const gaps = this.#gaps;
        this.#block = new Float32Array(this.channels * this.blockFrames);
        this.#filled = 0;
        this.#gaps = [];
        this.onBlock(block, gaps);
    }

    /** The highest magnitude of each channel since the last call. */
    takePeaks() {
        const peaks = this.#peaks;
        this.#peaks = new Array(this.channels).fill(0);
        return peaks;
    }
}
