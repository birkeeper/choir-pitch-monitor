// The loudness of a take: the levels measured while it is recorded, the gain chosen from them, and the
// limiter that turns claps down, all used to make a 16-bit version of the raw 24-bit recording (the
// playback copy and the FLAC download). See Research/take-gain-plan.md.
//
//   loudness   the gain puts the highest sample peak at -2 dBFS
//   claps      the gain puts the loudest singing at -2 dBFS instead, and a look-ahead limiter keeps
//              the claps above it at -2 dBFS (by at most GR_MAX_DB)
//
// Claps are recognised by their sound, not their level: a 10 ms block with more than 10% of its energy
// above 3 kHz is clap (sung peaks have 0-2%, claps 16-58%), and so are the 2 blocks on either side.
// The voice level is the 3rd-highest peak of the other blocks, so one or two low bangs (a bumped
// stand) do not set it.
//
// A plain script without import or export: the FLAC worker (a classic worker) loads it with
// importScripts, and the recorder worker and the page import it for its side effect. All find it as
// globalThis.TakeGain.

(function () {
    const TARGET_DB = -2;
    const CEILING = 10 ** (TARGET_DB / 20);
    const GR_MAX_DB = 10;                 // the most the limiter may turn anything down
    const GAIN_MAX_DB = 30;               // a take of near silence is not raised into amplified noise

    const LEVEL_BLOCK_SECONDS = 0.01;
    const HF_EDGE_HZ = 3000;
    const HF_SHARE = 0.10;
    const CLAP_SPREAD = 2;                // blocks either side of a clap block that are clap too
    const VOICE_RANK = 2;                 // the 3rd-highest non-clap block: 20 ms in all

    const LIMITER_BLOCK_SECONDS = 0.0005; // the gain curve is worked out on 0.5 ms blocks
    const LOOKAHEAD_BLOCKS = 5;           // a 5 ms ramp before each peak
    const FAST_RELEASE_MS = 50;
    const SLOW_ATTACK_MS = 150;           // the slow stage builds up only when the reduction lasts
    const SLOW_RELEASE_MS = 400;

    const toDb = (linear) => 20 * Math.log10(linear);

    /** Second-order Butterworth high-pass (bilinear, as scipy's butter(2, edge, 'highpass')). */
    function highPass(rate, edge) {
        const w = (2 * Math.PI * edge) / rate;
        const cos = Math.cos(w);
        const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
        const a0 = 1 + alpha;
        return {
            b0: (1 + cos) / 2 / a0, b1: -(1 + cos) / a0, b2: (1 + cos) / 2 / a0,
            a1: (-2 * cos) / a0, a2: (1 - alpha) / a0,
        };
    }

    /** Insert into a descending list kept at most `size` long. */
    function insertTop(list, value, size) {
        if (list.length >= size && value <= list[list.length - 1]) { return; }
        let at = list.length;
        while (at > 0 && list[at - 1] < value) { at--; }
        list.splice(at, 0, value);
        if (list.length > size) { list.pop(); }
    }

    /**
     * The levels of a take, measured as it is recorded: the highest sample peak, and the voice level
     * with the claps left out. Fed with interleaved samples; levels() can be asked at any time (a
     * pause) and recording can carry on after it.
     */
    class TakeLevels {
        #channels;
        #blockFrames;
        #filter;
        #x1 = 0; #x2 = 0; #y1 = 0; #y2 = 0;
        #peak = 0;
        #blockPeak = 0;
        #blockEnergy = 0;
        #blockHigh = 0;
        #blockCount = 0;
        // The last blocks, {peak, high}, oldest first. Those from index CLAP_SPREAD on are not yet
        // decided: whether they are clap depends on the blocks after them. It starts with stand-ins
        // (peak -1) so that the first blocks are decided like the others.
        #recent = Array.from({ length: CLAP_SPREAD }, () => ({ peak: -1, high: false }));
        #top = [];                        // highest non-clap block peaks, descending

        constructor(rate, channels) {
            this.#channels = channels;
            this.#blockFrames = Math.max(1, Math.round(rate * LEVEL_BLOCK_SECONDS));
            // A rate too low to have a 3 kHz band finds no claps.
            this.#filter = HF_EDGE_HZ < 0.45 * rate ? highPass(rate, HF_EDGE_HZ) : null;
        }

        /**
         * @param {ArrayLike<number>} samples interleaved
         * @param {number} scale multiplies the samples to full scale 1
         */
        add(samples, scale = 1) {
            const channels = this.#channels;
            const f = this.#filter;
            for (let i = 0; i + channels <= samples.length; i += channels) {
                let sum = 0;
                for (let c = 0; c < channels; c++) {
                    const value = samples[i + c] * scale;
                    const size = value < 0 ? -value : value;
                    if (size > this.#blockPeak) { this.#blockPeak = size; }
                    sum += value;
                }
                this.#blockEnergy += sum * sum;
                if (f) {
                    let y = f.b0 * sum + f.b1 * this.#x1 + f.b2 * this.#x2 - f.a1 * this.#y1 - f.a2 * this.#y2;
                    if (y > -1e-30 && y < 1e-30) { y = 0; }    // no subnormals in silence
                    this.#x2 = this.#x1; this.#x1 = sum;
                    this.#y2 = this.#y1; this.#y1 = y;
                    this.#blockHigh += y * y;
                }
                if (++this.#blockCount === this.#blockFrames) { this.#endBlock(); }
            }
        }

        #currentBlock() {
            return {
                peak: this.#blockPeak,
                high: this.#blockEnergy > 0 && this.#blockHigh / this.#blockEnergy > HF_SHARE,
            };
        }

        #endBlock() {
            const block = this.#currentBlock();
            if (block.peak > this.#peak) { this.#peak = block.peak; }
            this.#blockPeak = 0;
            this.#blockEnergy = 0;
            this.#blockHigh = 0;
            this.#blockCount = 0;
            this.#recent.push(block);
            if (this.#recent.length === 2 * CLAP_SPREAD + 1) {
                TakeLevels.#decide(this.#recent, CLAP_SPREAD, this.#top);
                this.#recent.shift();
            }
        }

        /** Count block `at` of `blocks` towards the voice level unless it is clap. */
        static #decide(blocks, at, top) {
            const block = blocks[at];
            if (block.peak < 0) { return; }
            for (let j = Math.max(0, at - CLAP_SPREAD); j <= Math.min(blocks.length - 1, at + CLAP_SPREAD); j++) {
                if (blocks[j].high) { return; }
            }
            insertTop(top, block.peak, VOICE_RANK + 1);
        }

        /**
         * The levels so far, linear: `peak` the highest sample, `voice` the voice level (0 when there
         * is none). The blocks still waiting for the ones after them are decided as if nothing followed.
         */
        levels() {
            const blocks = this.#recent.slice();
            if (this.#blockCount > 0) { blocks.push(this.#currentBlock()); }
            const top = this.#top.slice();
            for (let at = CLAP_SPREAD; at < blocks.length; at++) { TakeLevels.#decide(blocks, at, top); }
            return {
                peak: Math.max(this.#peak, this.#blockPeak),
                voice: top.length ? top[Math.min(VOICE_RANK, top.length - 1)] : 0,
            };
        }
    }

    /**
     * The gain (linear) for a take with these levels. Without clap suppression it puts the highest
     * peak at -2 dBFS; with it, the voice level, but never so high that the limiter has to turn the
     * highest peak down by more than GR_MAX_DB.
     */
    function chooseGain({ peak, voice }, claps) {
        if (!(peak > 0)) { return 1; }
        const reference = claps ? Math.max(voice, peak * 10 ** (-GR_MAX_DB / 20)) : peak;
        return Math.min(10 ** (GAIN_MAX_DB / 20), CEILING / reference);
    }

    /**
     * The limiter's gain per 0.5 ms block, from the block peaks after the gain. Never more than a
     * block and its neighbours allow, so a gain interpolated between block centres keeps every sample
     * at or below the ceiling.
     * @param {Float32Array} peaks linear, after the gain; replaced by the gains
     * @param {number} blockSeconds
     * @returns {Float32Array} the same array
     */
    function limiterGains(peaks, blockSeconds) {
        const n = peaks.length;
        const need = peaks;
        for (let i = 0; i < n; i++) { need[i] = peaks[i] > CEILING ? CEILING / peaks[i] : 1; }
        // Hold the lowest gain over the look-ahead either side, then ramp to it with a moving average
        // as wide: each average only uses values at or below what the middle block needs.
        const held = new Float32Array(n);
        const a = LOOKAHEAD_BLOCKS;
        for (let i = 0; i < n; i++) {
            let low = 1;
            for (let j = Math.max(0, i - a); j <= Math.min(n - 1, i + a); j++) { if (need[j] < low) { low = need[j]; } }
            held[i] = low;
        }
        let sum = 0;
        for (let j = 0; j <= Math.min(n - 1, a); j++) { sum += held[j]; }
        for (let i = 0; i < n; i++) {
            // The window i-a..i+a, the ends repeating the first and last block.
            const first = Math.max(0, i - a);
            const last = Math.min(n - 1, i + a);
            const padding = (a - (i - first)) * held[0] + (a - (last - i)) * held[n - 1];
            need[i] = (sum + padding) / (2 * a + 1);
            if (i + a + 1 < n) { sum += held[i + a + 1]; }
            if (i - a >= 0) { sum -= held[i - a]; }
        }
        // Two release stages, in dB of reduction: a fast one for single claps, and a slow one that
        // only builds up when the reduction lasts, so that loud passages do not pump.
        const ms = blockSeconds * 1000;
        const fast = Math.exp(-ms / FAST_RELEASE_MS);
        const slowAttack = Math.exp(-ms / SLOW_ATTACK_MS);
        const slowRelease = Math.exp(-ms / SLOW_RELEASE_MS);
        let fastDb = 0;
        let slowDb = 0;
        for (let i = 0; i < n; i++) {
            const target = -toDb(need[i]);
            fastDb = Math.max(target, fast * fastDb);
            const k = fastDb > slowDb ? slowAttack : slowRelease;
            slowDb = k * slowDb + (1 - k) * fastDb;
            held[i] = 10 ** (-Math.max(fastDb, slowDb) / 20);
        }
        for (let i = 0; i < n; i++) {
            need[i] = Math.min(held[i], held[Math.max(0, i - 1)], held[Math.min(n - 1, i + 1)]);
        }
        return need;
    }

    /** A fast generator of TPDF dither: the difference of two uniform values, -1..1 LSB. */
    function ditherSource(seed = 0x9e3779b9) {
        let state = seed >>> 0 || 1;
        const next = () => {
            state ^= state << 13; state >>>= 0;
            state ^= state >>> 17;
            state ^= state << 5; state >>>= 0;
            return state / 4294967296;
        };
        return () => next() - next();
    }

    /** A 44-byte PCM WAV header. */
    function wavHeader({ rate, channels, bits, dataBytes }) {
        const bytes = new ArrayBuffer(44);
        const view = new DataView(bytes);
        const text = (at, string) => { for (let i = 0; i < string.length; i++) { view.setUint8(at + i, string.charCodeAt(i)); } };
        const frameBytes = channels * (bits / 8);
        text(0, 'RIFF');
        view.setUint32(4, 36 + dataBytes, true);
        text(8, 'WAVE');
        text(12, 'fmt ');
        view.setUint32(16, 16, true);                  // size of the fmt chunk
        view.setUint16(20, 1, true);                   // PCM
        view.setUint16(22, channels, true);
        view.setUint32(24, rate, true);
        view.setUint32(28, rate * frameBytes, true);   // bytes per second
        view.setUint16(32, frameBytes, true);
        view.setUint16(34, bits, true);
        text(36, 'data');
        view.setUint32(40, dataBytes, true);
        return new Uint8Array(bytes);
    }

    globalThis.TakeGain = {
        TARGET_DB, CEILING, GR_MAX_DB, GAIN_MAX_DB, LIMITER_BLOCK_SECONDS,
        TakeLevels, chooseGain, limiterGains, ditherSource, wavHeader, toDb,
    };
})();
