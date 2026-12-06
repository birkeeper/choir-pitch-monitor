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
// left at zero, which the format defines as "not computed".

export const BLOCK_SIZE = 4096;
const MAX_ORDER = 4;
const MAX_PARTITION_ORDER = 6;
const MAX_RICE = 14;       // the largest parameter a 4-bit field can hold (15 means escape)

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
function residual(x, n, order, out) {
    switch (order) {
        case 0: for (let i = 0; i < n; i++) { out[i] = x[i]; } break;
        case 1: for (let i = 1; i < n; i++) { out[i] = x[i] - x[i - 1]; } break;
        case 2: for (let i = 2; i < n; i++) { out[i] = x[i] - 2 * x[i - 1] + x[i - 2]; } break;
        case 3: for (let i = 3; i < n; i++) { out[i] = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]; } break;
        default: for (let i = 4; i < n; i++) { out[i] = x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4]; }
    }
}

/** The order whose residual is smallest (sum of magnitudes, over the same samples for each). */
function bestOrder(x, n, scratch) {
    if (n <= MAX_ORDER) { return 0; }
    let best = 0;
    let bestSum = Infinity;
    for (let order = 0; order <= MAX_ORDER; order++) {
        residual(x, n, order, scratch);
        let sum = 0;
        for (let i = MAX_ORDER; i < n; i++) { sum += Math.abs(scratch[i]); }
        if (sum < bestSum) { bestSum = sum; best = order; }
    }
    return best;
}

/** Estimated cost in bits of a channel, to choose between stereo modes. */
function channelCost(x, n, scratch) {
    if (n <= MAX_ORDER) { return n * 16; }
    let best = Infinity;
    for (let order = 0; order <= MAX_ORDER; order++) {
        residual(x, n, order, scratch);
        let sum = 0;
        for (let i = MAX_ORDER; i < n; i++) { sum += Math.abs(scratch[i]); }
        best = Math.min(best, sum);
    }
    // A residual of mean magnitude m costs about log2(m) + 2 bits.
    const mean = best / (n - MAX_ORDER);
    return (n - MAX_ORDER) * (Math.log2(mean + 1) + 2);
}

/** Write one subframe. `bits` is the sample size of this channel (17 for a side channel). */
function writeSubframe(writer, x, n, bits, scratch, folded) {
    let constant = true;
    for (let i = 1; i < n; i++) { if (x[i] !== x[0]) { constant = false; break; } }
    if (constant) {
        writer.write(0, 8);                      // 0 + CONSTANT + no wasted bits
        writer.signed(x[0], bits);
        return;
    }

    const order = bestOrder(x, n, scratch);
    residual(x, n, order, scratch);
    writer.write(0, 1);
    writer.write(8 + order, 6);                  // FIXED, order 0..4
    writer.write(0, 1);
    for (let i = 0; i < order; i++) { writer.signed(x[i], bits); }

    // Fold the residuals to unsigned: 0 -1 1 -2 2 ... -> 0 1 2 3 4 ...
    const count = n - order;
    for (let i = 0; i < count; i++) {
        const r = scratch[order + i];
        folded[i] = r >= 0 ? 2 * r : -2 * r - 1;
    }

    // Partition order: the one with the smallest estimated size, among those whose partitions are whole.
    let bestPartition = 0;
    let bestBits = Infinity;
    for (let p = 0; p <= MAX_PARTITION_ORDER; p++) {
        if (n % (1 << p) !== 0 || (n >> p) <= order) { break; }
        const bitsHere = partitionBits(folded, n, order, p);
        if (bitsHere < bestBits) { bestBits = bitsHere; bestPartition = p; }
    }

    writer.write(0, 2);                          // Rice coding with 4-bit parameters
    writer.write(bestPartition, 4);
    const parts = 1 << bestPartition;
    const size = n >> bestPartition;
    let at = 0;
    for (let part = 0; part < parts; part++) {
        const length = part === 0 ? size - order : size;
        let sum = 0;
        for (let i = 0; i < length; i++) { sum += folded[at + i]; }
        const k = riceParameter(sum, length);
        writer.write(k, 4);
        for (let i = 0; i < length; i++) {
            const u = folded[at + i];
            writer.unary(Math.floor(u / (1 << k)));
            if (k > 0) { writer.write(u & ((1 << k) - 1), k); }
        }
        at += length;
    }
}

/** The Rice parameter that makes `length` values summing to `sum` the shortest. */
function riceParameter(sum, length) {
    if (length === 0) { return 0; }
    let best = 0;
    let bestBits = Infinity;
    for (let k = 0; k <= MAX_RICE; k++) {
        const bitsHere = length * (k + 1) + Math.floor(sum / 2 ** k);
        if (bitsHere < bestBits) { bestBits = bitsHere; best = k; }
        else { break; }
    }
    return best;
}

function partitionBits(folded, n, order, p) {
    const parts = 1 << p;
    const size = n >> p;
    let total = 4 * parts;
    let at = 0;
    for (let part = 0; part < parts; part++) {
        const length = part === 0 ? size - order : size;
        let sum = 0;
        for (let i = 0; i < length; i++) { sum += folded[at + i]; }
        const k = riceParameter(sum, length);
        total += length * (k + 1) + Math.floor(sum / 2 ** k);
        at += length;
    }
    return total;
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
    #scratch = new Int32Array(BLOCK_SIZE);
    #folded = new Int32Array(BLOCK_SIZE);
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
    header(totalFrames) {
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
        // bytes 26..41: MD5, zero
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
        writer.write(0, 4);                                   // sample rate: from the stream info

        let assignment = channels - 1;                        // independent channels
        let first = left;
        let second = right;
        if (channels === 2) {
            for (let i = 0; i < n; i++) {
                this.#side[i] = left[i] - right[i];
                this.#mid[i] = (left[i] + right[i]) >> 1;
            }
            const cost = {
                left: channelCost(left, n, this.#scratch),
                right: channelCost(right, n, this.#scratch),
                side: channelCost(this.#side, n, this.#scratch),
                mid: channelCost(this.#mid, n, this.#scratch),
            };
            const options = [
                [cost.left + cost.right, 1, left, right],           // 1 stereo: independent
                [cost.left + cost.side, 8, left, this.#side],       // left / side
                [cost.side + cost.right, 9, this.#side, right],     // side / right
                [cost.mid + cost.side, 10, this.#mid, this.#side],  // mid / side
            ];
            const winner = options.reduce((a, b) => (b[0] < a[0] ? b : a));
            assignment = winner[1];
            first = winner[2];
            second = winner[3];
        }
        writer.write(assignment, 4);
        writer.write(4, 3);                                   // 16 bits per sample
        writer.write(0, 1);
        writeFrameNumber(writer, this.#frameNumber++);
        if (sizeCode === 7) { writer.write(n - 1, 16); }
        writer.write(crc8(writer.bytes, writer.length), 8);

        // Subframes. The side channel has one bit more.
        const wide = (x) => x === this.#side;
        writeSubframe(writer, first, n, wide(first) ? 17 : 16, this.#scratch, this.#folded);
        if (channels === 2) {
            writeSubframe(writer, second, n, wide(second) ? 17 : 16, this.#scratch, this.#folded);
        }
        writer.align();
        const crc = crc16(writer.bytes, writer.length);
        writer.write(crc, 16);

        const frame = writer.bytes.slice(0, writer.length);
        this.minFrameBytes = Math.min(this.minFrameBytes, frame.length);
        this.maxFrameBytes = Math.max(this.maxFrameBytes, frame.length);
        return frame;
    }
}
