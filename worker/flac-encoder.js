// A FLAC encoder, for 16-bit audio.
//
// FLAC is lossless, so the encoder only decides how to describe each block of samples compactly: per
// channel, the best of the five fixed polynomial predictors (orders 0 to 4), whose small residuals are
// Rice coded with the best partitioning; for stereo, the best of left/right, left/side, side/right and
// mid/side. Blocks of silence become constant subframes. That does not squeeze quite as hard as the
// reference encoder's linear prediction (a few percent larger files), but it is short, needs no
// library, and its output is plain FLAC that any decoder reads.
//
// The format is the one in https://xiph.org/flac/format.html. The MD5 signature in the stream info is
// given by the caller (header's second argument): the MD5 of the samples, as a decoder can check.

export const BLOCK_SIZE = 4096;

// The frame header's code for the common sample rates; any other rate is left to the stream info.
const RATE_CODES = new Map([
    [88200, 1], [176400, 2], [192000, 3], [8000, 4], [16000, 5], [22050, 6], [24000, 7],
    [32000, 8], [44100, 9], [48000, 10], [96000, 11],
]);
const MAX_FIXED_ORDER = 4;
const MAX_LPC_ORDER = 12;           // the most the "subset" of FLAC, which all decoders play, has at 48 kHz
const LPC_PRECISION = 15;           // bits of a quantised predictor coefficient
const MAX_SHIFT = 15;
const MAX_PARTITION_ORDER = 8;
const MAX_RICE = 14;                // the largest parameter a 4-bit field can hold (15 means escape)
const MAX_RICE_WIDE = 30;           // and one of 5 bits
const WINDOW_SHAPES = [0.5, 0.1];   // Tukey windows the autocorrelation is taken through
const ORDERS_PER_WINDOW = 2;        // the orders each window promises most are tried for real

// --- checksums ----------------------------------------------------------------------------------

const CRC8 = new Uint8Array(256);
const CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
    let c8 = i;
    for (let bit = 0; bit < 8; bit++) { c8 = c8 & 0x80 ? ((c8 << 1) ^ 0x07) & 0xff : (c8 << 1) & 0xff; }
    CRC8[i] = c8;
    let c16 = i << 8;
    for (let bit = 0; bit < 8; bit++) { c16 = c16 & 0x8000 ? ((c16 << 1) ^ 0x8005) & 0xffff : (c16 << 1) & 0xffff; }
    CRC16[i] = c16;
}

function crc8(bytes, end) {
    let crc = 0;
    for (let i = 0; i < end; i++) { crc = CRC8[crc ^ bytes[i]]; }
    return crc;
}

function crc16(bytes, end) {
    let crc = 0;
    for (let i = 0; i < end; i++) { crc = ((crc << 8) & 0xffff) ^ CRC16[(crc >> 8) ^ bytes[i]]; }
    return crc;
}

// --- bits ---------------------------------------------------------------------------------------

class BitWriter {
    bytes;
    length = 0;       // whole bytes written
    #acc = 0;         // pending bits, right-aligned
    #bits = 0;        // how many (always < 8 between calls)

    constructor(capacity) { this.bytes = new Uint8Array(capacity); }

    #ensure(extra) {
        if (this.length + extra <= this.bytes.length) { return; }
        const grown = new Uint8Array(Math.max(this.bytes.length * 2, this.length + extra));
        grown.set(this.bytes.subarray(0, this.length));
        this.bytes = grown;
    }

    /** The low `count` bits of `value`, count up to 32. */
    write(value, count) {
        if (count > 24) {
            this.write(Math.floor(value / 65536) & ((1 << (count - 16)) - 1), count - 16);
            this.write(value & 0xffff, 16);
            return;
        }
        this.#ensure(4);
        this.#acc = ((this.#acc << count) | (value & ((1 << count) - 1))) >>> 0;
        this.#bits += count;
        while (this.#bits >= 8) {
            this.#bits -= 8;
            this.bytes[this.length++] = (this.#acc >>> this.#bits) & 0xff;
        }
        this.#acc &= (1 << this.#bits) - 1;
    }

    /** `count` zeros then a one (FLAC's unary code). */
    unary(count) {
        while (count >= 24) { this.write(0, 24); count -= 24; }
        this.write(1, count + 1);
    }

    /** A signed value in two's complement with `bits` bits. */
    signed(value, bits) { this.write(value < 0 ? value + 2 ** bits : value, bits); }

    align() { if (this.#bits > 0) { this.write(0, 8 - this.#bits); } }
}

// --- one channel ----------------------------------------------------------------------------------

/**
 * Residual of the fixed predictor of `order` over x[0..n): the order-th difference. Entries before
 * `order` are left as they are (they are the warm-up samples).
 */
function fixedResidual(x, n, order, out) {
    switch (order) {
        case 0: for (let i = 0; i < n; i++) { out[i] = x[i]; } break;
        case 1: for (let i = 1; i < n; i++) { out[i] = x[i] - x[i - 1]; } break;
        case 2: for (let i = 2; i < n; i++) { out[i] = x[i] - 2 * x[i - 1] + x[i - 2]; } break;
        case 3: for (let i = 3; i < n; i++) { out[i] = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]; } break;
        default: for (let i = 4; i < n; i++) { out[i] = x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4]; }
    }
}

const windows = new Map();

/** A Tukey window of `n` points: a cosine taper over a fraction `shape` of them, flat in between. */
function tukey(n, shape) {
    const key = `${n}/${shape}`;
    let w = windows.get(key);
    if (w) { return w; }
    w = new Float64Array(n).fill(1);
    const taper = Math.floor((shape / 2) * n) - 1;
    for (let i = 0; i <= taper && taper > 0; i++) {
        const v = 0.5 - 0.5 * Math.cos((Math.PI * i) / taper);
        w[i] = v;
        w[n - taper - 1 + i] = v;
    }
    windows.set(key, w);
    return w;
}

/** The estimated Rice parameter (and bits) of `length` folded values that sum to `sum`. */
function riceParameter(sum, length) {
    if (length === 0 || sum === 0) { return 0; }
    const start = Math.min(MAX_RICE_WIDE - 2, Math.max(0, Math.floor(Math.log2(sum / length)) - 1));
    let best = start;
    let bestBits = Infinity;
    for (let k = start; k <= Math.min(MAX_RICE_WIDE, start + 2); k++) {
        const bitsHere = length * (k + 1) + Math.floor(sum / 2 ** k);
        if (bitsHere < bestBits) { bestBits = bitsHere; best = k; }
    }
    return best;
}

/**
 * Codes one channel of one block: tries a constant, the fixed predictors and linear prediction, with
 * Rice partitioning of each residual, and keeps the smallest. `analyse` finds it and its size in bits;
 * `write` puts it in the frame. The coder keeps what it found until the next `analyse`.
 */
class ChannelCoder {
    bits = 0;                               // size of the best coding found, in bits
    #kind = 'verbatim';                     // constant | verbatim | fixed | lpc
    #order = 0;
    #coefficients = new Int32Array(MAX_LPC_ORDER);
    #shift = 0;
    #partitionOrder = 0;
    #wide = false;                          // Rice parameters of 5 bits
    #residual = new Int32Array(BLOCK_SIZE); // of the best coding
    #spare = new Int32Array(BLOCK_SIZE);    // of the one being tried
    #folded = new Float64Array(BLOCK_SIZE);
    #levels = [new Float64Array(1 << MAX_PARTITION_ORDER), new Float64Array(1 << MAX_PARTITION_ORDER)];
    #windowed = new Float64Array(BLOCK_SIZE);
    #autocorrelation = new Float64Array(MAX_LPC_ORDER + 1);
    #lp = new Float64Array(MAX_LPC_ORDER);
    #candidates = Array.from({ length: MAX_LPC_ORDER }, () => new Float64Array(MAX_LPC_ORDER));
    #errors = new Float64Array(MAX_LPC_ORDER);
    #quantised = new Int32Array(MAX_LPC_ORDER);

    /** Size in bits of the Rice-coded residual `res[order..n)`, with the partitioning that gives it. */
    #rice(res, n, order) {
        const folded = this.#folded;
        const count = n - order;
        for (let i = 0; i < count; i++) {
            const r = res[order + i];
            folded[i] = r >= 0 ? 2 * r : -2 * r - 1;
        }
        let top = 0;
        while (top < MAX_PARTITION_ORDER && n % (1 << (top + 1)) === 0 && (n >> (top + 1)) > order) { top++; }

        // Sums of the smallest partitions, then pairs of them, up to the whole block.
        let sums = this.#levels[0];
        let other = this.#levels[1];
        const size = n >> top;
        for (let part = 0, at = 0; part < (1 << top); part++) {
            const length = part === 0 ? size - order : size;
            let sum = 0;
            for (let i = 0; i < length; i++) { sum += folded[at + i]; }
            sums[part] = sum;
            at += length;
        }
        let bestBits = Infinity;
        let bestOrder = 0;
        let bestWide = false;
        for (let p = top; p >= 0; p--) {
            const parts = 1 << p;
            const partSize = n >> p;
            let total = 0;
            let widest = 0;
            for (let part = 0; part < parts; part++) {
                const length = part === 0 ? partSize - order : partSize;
                const k = riceParameter(sums[part], length);
                widest = Math.max(widest, k);
                total += length * (k + 1) + Math.floor(sums[part] / 2 ** k);
            }
            const wide = widest > MAX_RICE;
            total += parts * (wide ? 5 : 4);
            if (total < bestBits) { bestBits = total; bestOrder = p; bestWide = wide; }
            for (let part = 0; part < (parts >> 1); part++) { other[part] = sums[2 * part] + sums[2 * part + 1]; }
            [sums, other] = [other, sums];
        }
        this.#partitionOrder = bestOrder;
        this.#wide = bestWide;
        return bestBits + 2 + 4;      // coding method, partition order
    }

    /** Keep the coding just tried (its residual is in #spare) if it is the smallest so far. */
    #offer(kind, order, bits, x, n) {
        const total = this.#rice(this.#spare, n, order) + bits;
        if (total >= this.bits) { return; }
        this.bits = total;
        this.#kind = kind;
        this.#order = order;
        [this.#residual, this.#spare] = [this.#spare, this.#residual];
        this.#best = { partitionOrder: this.#partitionOrder, wide: this.#wide };
    }
    #best = { partitionOrder: 0, wide: false };

    /** Find the best coding of x[0..n), whose samples are `bits` wide. */
    analyse(x, n, bits) {
        this.#kind = 'verbatim';
        this.bits = 8 + n * bits;
        let constant = true;
        for (let i = 1; i < n; i++) { if (x[i] !== x[0]) { constant = false; break; } }
        if (constant) {
            this.#kind = 'constant';
            this.bits = 8 + bits;
            return;
        }

        // Fixed predictors: the order with the smallest residual.
        let fixed = 0;
        if (n > MAX_FIXED_ORDER) {
            let bestSum = Infinity;
            for (let order = 0; order <= MAX_FIXED_ORDER; order++) {
                fixedResidual(x, n, order, this.#spare);
                let sum = 0;
                for (let i = MAX_FIXED_ORDER; i < n; i++) { sum += Math.abs(this.#spare[i]); }
                if (sum < bestSum) { bestSum = sum; fixed = order; }
            }
        }
        if (n > fixed) {
            fixedResidual(x, n, fixed, this.#spare);
            this.#offer('fixed', fixed, 8 + fixed * bits, x, n);
        }

        // Linear prediction, from the autocorrelation of the windowed block.
        const maxOrder = Math.min(MAX_LPC_ORDER, n - 1);
        if (maxOrder < 1 || n < 32) { return; }
        const tried = new Set();
        for (const shape of WINDOW_SHAPES) {
            if (!this.#analyseWindow(x, n, shape, maxOrder)) { continue; }
            // The orders the errors promise most, then tried for real.
            const estimates = [];
            for (let order = 1; order <= maxOrder; order++) {
                const scale = 0.5 / (n - order);
                const perSample = Math.max(0, 0.5 * Math.log2(scale * Math.max(this.#errors[order - 1], 1e-30)));
                estimates.push([perSample * (n - order) + order * (bits + LPC_PRECISION), order]);
            }
            estimates.sort((a, b) => a[0] - b[0]);
            for (const [, order] of estimates.slice(0, ORDERS_PER_WINDOW)) {
                const key = `${shape}/${order}`;
                if (tried.has(key)) { continue; }
                tried.add(key);
                this.#tryLpc(x, n, bits, order);
            }
        }
    }

    /** Autocorrelation and Levinson-Durbin: the predictors of orders 1..maxOrder. False if there are none. */
    #analyseWindow(x, n, shape, maxOrder) {
        const window = tukey(n, shape);
        const w = this.#windowed;
        for (let i = 0; i < n; i++) { w[i] = x[i] * window[i]; }
        const autoc = this.#autocorrelation;
        for (let lag = 0; lag <= maxOrder; lag++) {
            let sum = 0;
            for (let i = lag; i < n; i++) { sum += w[i] * w[i - lag]; }
            autoc[lag] = sum;
        }
        if (autoc[0] <= 0) { return false; }
        autoc[0] *= 1 + 1e-9;           // a little noise floor, as libFLAC does, keeps the recursion stable
        const lp = this.#lp;
        let error = autoc[0];
        for (let i = 0; i < maxOrder; i++) {
            let r = -autoc[i + 1];
            for (let j = 0; j < i; j++) { r -= lp[j] * autoc[i - j]; }
            r /= error;
            lp[i] = r;
            for (let j = 0; j < (i >> 1); j++) {
                const t = lp[j];
                lp[j] += r * lp[i - 1 - j];
                lp[i - 1 - j] += r * t;
            }
            if (i & 1) { lp[i >> 1] += lp[i >> 1] * r; }
            error *= 1 - r * r;
            for (let j = 0; j <= i; j++) { this.#candidates[i][j] = -lp[j]; }
            this.#errors[i] = error;
            if (!(error > 0)) {
                for (let k = i + 1; k < maxOrder; k++) { this.#errors[k] = Infinity; }
                return true;
            }
        }
        return true;
    }

    #tryLpc(x, n, bits, order) {
        const coefficients = this.#candidates[order - 1];
        let largest = 0;
        for (let j = 0; j < order; j++) { largest = Math.max(largest, Math.abs(coefficients[j])); }
        if (!(largest > 0) || !Number.isFinite(largest)) { return; }
        let shift = LPC_PRECISION - (Math.floor(Math.log2(largest)) + 1) - 1;
        if (shift < 0) { return; }
        shift = Math.min(shift, MAX_SHIFT);
        const limit = 2 ** (LPC_PRECISION - 1);
        const q = this.#quantised;
        let carry = 0;
        for (let j = 0; j < order; j++) {
            carry += coefficients[j] * 2 ** shift;
            q[j] = Math.max(-limit, Math.min(limit - 1, Math.round(carry)));
            carry -= q[j];
        }
        // The prediction is a sum of products of 16-17 bit samples and 15 bit coefficients: it stays
        // exact in a double, which an int32 would not.
        const out = this.#spare;
        const scale = 2 ** -shift;
        for (let i = order; i < n; i++) {
            let sum = 0;
            for (let j = 0; j < order; j++) { sum += q[j] * x[i - 1 - j]; }
            const r = x[i] - Math.floor(sum * scale);
            if (r > 2 ** 30 || r < -(2 ** 30)) { return; }
            out[i] = r;
        }
        const before = this.bits;
        this.#offer('lpc', order, 8 + order * bits + 4 + 5 + order * LPC_PRECISION, x, n);
        if (this.bits < before) {
            this.#shift = shift;
            this.#coefficients.set(q.subarray(0, order));
        }
    }

    /** Write the subframe found by the last `analyse` of x. */
    write(writer, x, n, bits) {
        if (this.#kind === 'constant') {
            writer.write(0, 8);                  // 0 + CONSTANT + no wasted bits
            writer.signed(x[0], bits);
            return;
        }
        if (this.#kind === 'verbatim') {
            writer.write(1 << 1, 8);
            for (let i = 0; i < n; i++) { writer.signed(x[i], bits); }
            return;
        }
        const order = this.#order;
        writer.write(0, 1);
        writer.write(this.#kind === 'fixed' ? 8 + order : 32 + order - 1, 6);
        writer.write(0, 1);
        for (let i = 0; i < order; i++) { writer.signed(x[i], bits); }
        if (this.#kind === 'lpc') {
            writer.write(LPC_PRECISION - 1, 4);
            writer.signed(this.#shift, 5);
            for (let j = 0; j < order; j++) { writer.signed(this.#coefficients[j], LPC_PRECISION); }
        }

        const { partitionOrder, wide } = this.#best;
        const res = this.#residual;
        writer.write(wide ? 1 : 0, 2);
        writer.write(partitionOrder, 4);
        const parts = 1 << partitionOrder;
        const size = n >> partitionOrder;
        let at = order;
        for (let part = 0; part < parts; part++) {
            const length = part === 0 ? size - order : size;
            let sum = 0;
            for (let i = 0; i < length; i++) {
                const r = res[at + i];
                sum += r >= 0 ? 2 * r : -2 * r - 1;
            }
            const k = riceParameter(sum, length);
            writer.write(k, wide ? 5 : 4);
            const unit = 2 ** k;
            for (let i = 0; i < length; i++) {
                const r = res[at + i];
                const u = r >= 0 ? 2 * r : -2 * r - 1;
                const high = Math.floor(u / unit);
                writer.unary(high);
                if (k > 0) { writer.write(u - high * unit, k); }
            }
            at += length;
        }
    }
}

// --- the stream -----------------------------------------------------------------------------------

/** UTF-8 style coding of the frame number, as the frame header wants. */
function writeFrameNumber(writer, value) {
    if (value < 0x80) { writer.write(value, 8); return; }
    let extra = 1;
    while (value >= 2 ** (5 * extra + 6) && extra < 6) { extra++; }
    const first = (0xff << (8 - extra - 1)) & 0xff;
    writer.write(first | Math.floor(value / 2 ** (6 * extra)), 8);
    for (let i = extra - 1; i >= 0; i--) { writer.write(0x80 | (Math.floor(value / 2 ** (6 * i)) & 0x3f), 8); }
}

export class FlacEncoder {
    #rate;
    #channels;
    #frameNumber = 0;
    #coders = [new ChannelCoder(), new ChannelCoder(), new ChannelCoder(), new ChannelCoder()];   // left, right, side, mid
    #left = new Int32Array(BLOCK_SIZE);
    #right = new Int32Array(BLOCK_SIZE);
    #mid = new Int32Array(BLOCK_SIZE);
    #side = new Int32Array(BLOCK_SIZE);

    /** Smallest and largest frame written, for the stream info. */
    minFrameBytes = Infinity;
    maxFrameBytes = 0;

    constructor(rate, channels) {
        if (channels < 1 || channels > 2) { throw new Error('only mono and stereo are supported'); }
        this.#rate = rate;
        this.#channels = channels;
    }

    /**
     * The "fLaC" marker and the stream info block, 42 bytes. Written once before the frames, and again
     * (with the final sizes) over the first 42 bytes when everything is known.
     */
    header(totalFrames, md5 = new Uint8Array(16)) {
        const bytes = new Uint8Array(42);
        const view = new DataView(bytes.buffer);
        bytes.set([0x66, 0x4c, 0x61, 0x43]);                 // fLaC
        bytes[4] = 0x80;                                      // last metadata block, STREAMINFO
        view.setUint8(5, 0); view.setUint16(6, 34);           // block length 34
        view.setUint16(8, BLOCK_SIZE);                        // minimum block size
        view.setUint16(10, BLOCK_SIZE);                       // maximum block size
        const min = Number.isFinite(this.minFrameBytes) ? this.minFrameBytes : 0;
        view.setUint8(12, min >> 16); view.setUint16(13, min & 0xffff);
        view.setUint8(15, this.maxFrameBytes >> 16); view.setUint16(16, this.maxFrameBytes & 0xffff);
        // 20 bits rate, 3 bits channels - 1, 5 bits bits per sample - 1, 36 bits total samples
        view.setUint8(18, this.#rate >> 12);
        view.setUint8(19, (this.#rate >> 4) & 0xff);
        view.setUint8(20, ((this.#rate & 0xf) << 4) | ((this.#channels - 1) << 1) | 0);   // bps-1 = 15: top bit 0
        view.setUint8(21, (15 << 4) | (Math.floor(totalFrames / 2 ** 32) & 0xf));
        view.setUint32(22, totalFrames >>> 0);
        bytes.set(md5, 26);
        return bytes;
    }

    /**
     * Encode one block of up to BLOCK_SIZE frames.
     * @param {Int16Array} samples interleaved
     * @returns {Uint8Array} one FLAC frame
     */
    encode(samples) {
        const channels = this.#channels;
        const n = samples.length / channels;
        const writer = new BitWriter(n * channels * 3 + 64);

        const left = this.#left;
        const right = this.#right;
        for (let i = 0; i < n; i++) {
            left[i] = samples[i * channels];
            if (channels === 2) { right[i] = samples[i * 2 + 1]; }
        }

        // Frame header.
        writer.write(0xfff8 >> 0, 16);                        // sync, reserved, fixed block size
        const sizeCode = n === BLOCK_SIZE ? 12 : 7;           // 4096, else 16 bits (n - 1) after the header
        writer.write(sizeCode, 4);
        writer.write(RATE_CODES.get(this.#rate) ?? 0, 4);     // sample rate (0: from the stream info)

        let assignment = channels - 1;                        // independent channels
        let first = left;
        let second = right;
        let coderFirst = this.#coders[0];
        let coderSecond = this.#coders[1];
        if (channels === 2) {
            for (let i = 0; i < n; i++) {
                this.#side[i] = left[i] - right[i];
                this.#mid[i] = (left[i] + right[i]) >> 1;
            }
            const [codeLeft, codeRight, codeSide, codeMid] = this.#coders;
            codeLeft.analyse(left, n, 16);
            codeRight.analyse(right, n, 16);
            codeSide.analyse(this.#side, n, 17);
            codeMid.analyse(this.#mid, n, 16);
            const options = [
                [codeLeft.bits + codeRight.bits, 1, left, right, codeLeft, codeRight],        // independent
                [codeLeft.bits + codeSide.bits, 8, left, this.#side, codeLeft, codeSide],     // left / side
                [codeSide.bits + codeRight.bits, 9, this.#side, right, codeSide, codeRight],  // side / right
                [codeMid.bits + codeSide.bits, 10, this.#mid, this.#side, codeMid, codeSide], // mid / side
            ];
            const winner = options.reduce((a, b) => (b[0] < a[0] ? b : a));
            assignment = winner[1];
            first = winner[2];
            second = winner[3];
            coderFirst = winner[4];
            coderSecond = winner[5];
        } else {
            coderFirst.analyse(left, n, 16);
        }
        writer.write(assignment, 4);
        writer.write(4, 3);                                   // 16 bits per sample
        writer.write(0, 1);
        writeFrameNumber(writer, this.#frameNumber++);
        if (sizeCode === 7) { writer.write(n - 1, 16); }
        writer.write(crc8(writer.bytes, writer.length), 8);

        // Subframes. The side channel has one bit more.
        const wide = (x) => x === this.#side;
        coderFirst.write(writer, first, n, wide(first) ? 17 : 16);
        if (channels === 2) { coderSecond.write(writer, second, n, wide(second) ? 17 : 16); }
        writer.align();
        const crc = crc16(writer.bytes, writer.length);
        writer.write(crc, 16);

        const frame = writer.bytes.slice(0, writer.length);
        this.minFrameBytes = Math.min(this.minFrameBytes, frame.length);
        this.maxFrameBytes = Math.max(this.maxFrameBytes, frame.length);
        return frame;
    }
}
