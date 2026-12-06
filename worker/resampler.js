// Streaming sample-rate conversion by windowed-sinc interpolation, for any ratio.
//
// The microphone records at whatever rate its device runs at (44.1 kHz, 48 kHz, ...) and the model
// needs 22050 Hz, so the live path has to convert between rates that are not whole multiples of each
// other. The offline path gets this from decodeAudioData; here it is done by hand.
//
// Each output sample is the input convolved with a low-pass sinc, centred between the two input
// samples that surround it, so there is no zeroth-order-hold or linear-interpolation aliasing. The
// kernel is a Blackman-windowed sinc with HALF_WIDTH zero crossings on each side, cut off a little
// below the lower of the two Nyquist frequencies (CUTOFF), tabulated finely and read with linear
// interpolation. The weights of each output are normalised to sum to 1, which keeps the gain at DC
// exactly 1 whatever the phase.
//
// Output n is the signal at input position n * inRate / outRate; the position is computed from n,
// not accumulated, so it cannot drift over a 30 minute take.

const HALF_WIDTH = 16;          // zero crossings of the sinc on each side of the centre
const CUTOFF = 0.9;             // of the lower Nyquist frequency
const OVERSAMPLE = 256;         // kernel table entries per input sample

export class Resampler {
    #ratio;                     // input samples per output sample
    #radius;                    // kernel half-width in input samples
    #table;
    #gain;
    #buffer;                    // input held back for the kernel
    #base;                      // absolute input index of #buffer[0]; starts negative (zero history)
    #next = 0;                  // index of the next output sample
    #inputTotal = 0;

    constructor(inRate, outRate) {
        this.#ratio = inRate / outRate;
        // Cut-off in cycles per input sample.
        const cutoff = 0.5 * Math.min(1, outRate / inRate) * CUTOFF;
        this.#radius = HALF_WIDTH / (2 * cutoff);

        const size = Math.ceil(this.#radius * OVERSAMPLE) + 2;
        this.#table = new Float64Array(size);
        for (let i = 0; i < size; i++) {
            const x = i / OVERSAMPLE;
            const u = Math.min(1, x / this.#radius);
            const window = 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
            const arg = 2 * cutoff * x;
            const sinc = arg === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
            this.#table[i] = 2 * cutoff * sinc * window;
        }
        this.#gain = 1;

        const history = Math.ceil(this.#radius) + 1;
        this.#buffer = new Float32Array(history);
        this.#base = -history;
    }

    /** Samples of output produced per sample of input. */
    get outputPerInput() { return 1 / this.#ratio; }

    /**
     * Convert a block. Returns the output that can be finished with the input so far; the rest
     * waits for the next block (or flush()).
     * @param {Float32Array} input
     * @returns {Float32Array}
     */
    process(input) {
        const merged = new Float32Array(this.#buffer.length + input.length);
        merged.set(this.#buffer);
        merged.set(input, this.#buffer.length);
        this.#buffer = merged;
        this.#inputTotal += input.length;
        // An output needs input up to ceil(position + radius), i.e. index < inputTotal.
        return this.#produce(this.#base + merged.length);
    }

    /**
     * The tail: the outputs that lie within the input but needed samples beyond it, which are taken
     * to be zero. Call once, at the end of the signal.
     */
    flush() {
        const history = Math.ceil(this.#radius) + 1;
        const padded = new Float32Array(this.#buffer.length + history);
        padded.set(this.#buffer);
        this.#buffer = padded;
        // Only outputs positioned inside the real input are wanted.
        return this.#produce(this.#base + padded.length, this.#inputTotal);
    }

    #produce(availableEnd, limit = Infinity) {
        const radius = this.#radius;
        const buffer = this.#buffer;
        const table = this.#table;
        const out = [];
        for (;;) {
            const position = this.#next * this.#ratio;                // absolute, in input samples
            if (position >= limit) { break; }
            if (Math.ceil(position + radius) >= availableEnd) { break; }
            const first = Math.ceil(position - radius);
            const last = Math.floor(position + radius);
            let sum = 0;
            let weights = 0;
            for (let i = first; i <= last; i++) {
                const at = Math.abs(i - position) * OVERSAMPLE;
                const k = Math.floor(at);
                const weight = table[k] + (table[k + 1] - table[k]) * (at - k);
                weights += weight;
                sum += weight * buffer[i - this.#base];
            }
            out.push(sum / weights * this.#gain);
            this.#next++;
        }

        // Keep what the next output still needs.
        const keepFrom = Math.max(this.#base, Math.floor(this.#next * this.#ratio - radius) - 1);
        if (keepFrom > this.#base) {
            this.#buffer = buffer.slice(keepFrom - this.#base);
            this.#base = keepFrom;
        }
        return Float32Array.from(out);
    }
}
