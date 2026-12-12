// Turns the AudioData chunks of a MediaStreamTrackProcessor into the blocks the rest of the app takes:
// interleaved Float32 of `blockFrames` frames.
//
// Every chunk carries the time it was captured. A chunk that starts later than the previous one ended
// means audio was lost on the way here; that stretch is filled with silence, so that the take keeps its
// length and the charts stay on its timeline, and it is reported with the block it falls in.
//
// The check compares each chunk with the one before it, not with the start of the stream: the clock of
// the timestamps and the clock of the samples drift apart by a few parts per million, which adds up
// over a long take but never makes one chunk jump. A lost chunk is a jump of a whole chunk (10 ms in
// Chrome); jitter is far smaller, so a jump of more than half the previous chunk counts as a gap.

const GAP_FRACTION = 0.5;
const MAX_GAP_SECONDS = 60;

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
    #plane = null;          // scratch for one channel of a chunk
    #nextTimestamp = null;  // µs: where the previous chunk ended

    /** Take one chunk. The caller closes it. */
    push(data) {
        const frames = data.numberOfFrames;
        if (!this.rate) { this.rate = data.sampleRate; }
        if (this.#nextTimestamp !== null) {
            const late = data.timestamp - this.#nextTimestamp;          // µs
            const chunkDuration = (frames / this.rate) * 1e6;
            if (late > GAP_FRACTION * chunkDuration) {
                const missing = Math.round(Math.min(late / 1e6, MAX_GAP_SECONDS) * this.rate);
                this.#silence(missing);
            }
        }
        this.#nextTimestamp = data.timestamp + (frames / this.rate) * 1e6;

        if (!this.#plane || this.#plane.length < frames) { this.#plane = new Float32Array(frames); }
        const plane = this.#plane;
        const sourceChannels = data.numberOfChannels;
        // Copy channel by channel into the block; a mono chunk on a stereo block fills both.
        let done = 0;
        while (done < frames) {
            const take = Math.min(frames - done, this.blockFrames - this.#filled);
            for (let channel = 0; channel < this.channels; channel++) {
                const planeIndex = Math.min(channel, sourceChannels - 1);
                data.copyTo(plane, { planeIndex, frameOffset: done, frameCount: take, format: 'f32-planar' });
                let peak = this.#peaks[channel];
                for (let i = 0; i < take; i++) {
                    const value = plane[i];
                    this.#block[(this.#filled + i) * this.channels + channel] = value;
                    const magnitude = value < 0 ? -value : value;
                    if (magnitude > peak) { peak = magnitude; }
                }
                this.#peaks[channel] = peak;
            }
            this.#filled += take;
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
