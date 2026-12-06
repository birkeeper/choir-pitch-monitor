// MD5, incrementally (RFC 1321). FLAC's stream info carries the MD5 of the decoded samples, which for
// 16-bit audio is the MD5 of the little-endian interleaved sample bytes: the data of the WAV file.

const K = new Uint32Array(64);
for (let i = 0; i < 64; i++) { K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0; }
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

export class Md5 {
    #state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
    #tail = new Uint8Array(64);
    #tailLength = 0;
    #length = 0;           // bytes in total
    #words = new Uint32Array(16);

    #block(bytes, at) {
        const m = this.#words;
        for (let i = 0; i < 16; i++) {
            const j = at + 4 * i;
            m[i] = (bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24)) >>> 0;
        }
        let [a, b, c, d] = this.#state;
        for (let i = 0; i < 64; i++) {
            let f;
            let g;
            if (i < 16) { f = (b & c) | (~b & d); g = i; }
            else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
            else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
            else { f = c ^ (b | ~d); g = (7 * i) % 16; }
            const sum = (a + f + K[i] + m[g]) >>> 0;
            const shift = S[(i >> 4) * 4 + (i & 3)];
            a = d; d = c; c = b;
            b = (b + ((sum << shift) | (sum >>> (32 - shift)))) >>> 0;
        }
        this.#state[0] += a; this.#state[1] += b; this.#state[2] += c; this.#state[3] += d;
    }

    /** @param {Uint8Array} bytes */
    update(bytes) {
        this.#length += bytes.length;
        let at = 0;
        if (this.#tailLength > 0) {
            const take = Math.min(64 - this.#tailLength, bytes.length);
            this.#tail.set(bytes.subarray(0, take), this.#tailLength);
            this.#tailLength += take;
            at = take;
            if (this.#tailLength < 64) { return; }
            this.#block(this.#tail, 0);
            this.#tailLength = 0;
        }
        for (; at + 64 <= bytes.length; at += 64) { this.#block(bytes, at); }
        this.#tail.set(bytes.subarray(at), 0);
        this.#tailLength = bytes.length - at;
    }

    /** The 16-byte digest. The object is spent afterwards. */
    digest() {
        const bits = this.#length * 8;
        const padding = new Uint8Array(((this.#tailLength < 56 ? 56 : 120) - this.#tailLength) + 8);
        padding[0] = 0x80;
        const view = new DataView(padding.buffer);
        view.setUint32(padding.length - 8, bits >>> 0, true);
        view.setUint32(padding.length - 4, Math.floor(bits / 2 ** 32), true);
        this.update(padding);
        const out = new Uint8Array(16);
        const outView = new DataView(out.buffer);
        for (let i = 0; i < 4; i++) { outView.setUint32(4 * i, this.#state[i], true); }
        return out;
    }
}
