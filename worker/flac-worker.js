// Makes the 16-bit versions of a take from its raw WAV file in the origin private file system, in
// blocks, so a take of any length needs only a few blocks of memory:
//
//   ENCODE   a FLAC file, for the download
//   RENDER   a 16-bit WAV file, the copy that is played when the loudness is turned up
//
// Both apply the same processing (worker/take-gain.js): the gain, the limiter against claps when asked,
// TPDF dither and rounding to 16 bits. With the limiter the file is read twice: once for the peaks the
// limiter has to bring down, once to write.
//
// The encoding is done by libFLAC, the reference encoder, as WebAssembly (libraries/libflac, from
// libflacjs), at level 5: files within about 1% of the size of level 8, in a quarter of the time.
//
// This is a classic worker (not a module): the library is a plain script that importScripts loads.
//
// Messages in: {type:'ENCODE'|'RENDER', wav, out (file names), gain (linear), limit (boolean)},
// {type:'CANCEL'}. Out: {type:'PROGRESS', fraction}, {type:'DONE', bytes}, {type:'ERROR', message}
// (or {type:'CANCELLED'}).

// The library looks for its .wasm next to itself unless told where.
self.FLAC_SCRIPT_LOCATION = new URL('../libraries/libflac/', self.location.href).href;
importScripts('../libraries/libflac/libflac.min.wasm.js');
importScripts('./take-gain.js');

const { limiterGains, ditherSource, wavHeader, LIMITER_BLOCK_SECONDS } = self.TakeGain;

const COMPRESSION_LEVEL = 5;           // level 8 is about 0.7% smaller but four times slower
const BLOCK_SIZE = 4096;          // frames per FLAC block (the "subset" maximum for 48 kHz and below)

let cancelled = false;

const ready = new Promise((resolve) => {
    if (self.Flac.isReady()) { resolve(); } else { self.Flac.on('ready', resolve); }
});

async function readHeader(file) {
    const bytes = new Uint8Array(await file.slice(0, 44).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const text = (at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
    const bits = view.getUint16(34, true);
    if (text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE' || text(12, 4) !== 'fmt ' || text(36, 4) !== 'data'
        || view.getUint16(20, true) !== 1 || (bits !== 16 && bits !== 24)) {
        throw new Error('the recording is not a 16- or 24-bit WAV file');
    }
    return {
        channels: view.getUint16(22, true),
        rate: view.getUint32(24, true),
        bytes: bits / 8,
        dataBytes: view.getUint32(40, true),
    };
}

// Frames read at a time: about a megabyte and a half of 24-bit stereo audio.
const READ_FRAMES = BLOCK_SIZE * 64;

function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) { out[i] = parseInt(hex.substr(2 * i, 2), 16); }
    return out;
}

/** The samples of WAV bytes as floats, full scale 1. */
function toFloats(buffer, bytes) {
    if (bytes === 2) {
        const ints = new Int16Array(buffer);
        const out = new Float32Array(ints.length);
        for (let i = 0; i < ints.length; i++) { out[i] = ints[i] / 32768; }
        return out;
    }
    const raw = new Uint8Array(buffer);
    const out = new Float32Array(raw.length / 3);
    for (let i = 0, at = 0; i < out.length; i++, at += 3) {
        // The third byte shifted to the top of 32 bits and back keeps the sign.
        out[i] = (((raw[at + 2] << 24) | (raw[at + 1] << 16) | (raw[at] << 8)) >> 8) / 8388608;
    }
    return out;
}

/**
 * Read the take block by block. `each` gets the floats and the first frame; progress is reported from
 * `from` to `to` of the whole job, and CANCEL is let in now and then.
 */
async function readBlocks(file, format, frames, each, from = 0, to = 1) {
    const { channels, bytes } = format;
    let lastReport = 0;
    for (let start = 0; start < frames; start += READ_FRAMES) {
        if (cancelled) { throw new Error('cancelled'); }
        const count = Math.min(READ_FRAMES, frames - start);
        const frameBytes = channels * bytes;
        const buffer = await file.slice(44 + start * frameBytes, 44 + (start + count) * frameBytes).arrayBuffer();
        await each(toFloats(buffer, bytes), start, count);
        const now = performance.now();
        if (now - lastReport > 200) {
            lastReport = now;
            self.postMessage({ type: 'PROGRESS', fraction: from + (to - from) * ((start + count) / frames) });
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }
}

/**
 * The gain of every frame: the take's gain, times the limiter's where it acts. Returns a function of
 * the frame number. With the limiter this reads the whole take once for its peaks.
 */
async function frameGains(file, format, frames, gain, limit) {
    if (!limit) { return () => gain; }
    const { channels, rate } = format;
    const blockFrames = Math.max(1, Math.round(rate * LIMITER_BLOCK_SECONDS));
    const blocks = Math.ceil(frames / blockFrames);
    const peaks = new Float32Array(blocks);
    await readBlocks(file, format, frames, (samples, start, count) => {
        for (let f = 0; f < count; f++) {
            const block = Math.floor((start + f) / blockFrames);
            let peak = peaks[block];
            for (let c = 0; c < channels; c++) {
                const value = Math.abs(samples[f * channels + c]) * gain;
                if (value > peak) { peak = value; }
            }
            peaks[block] = peak;
        }
    }, 0, 0.4);
    const curve = limiterGains(peaks, blockFrames / rate);
    // Interpolated between the block centres; never above what the blocks either side allow.
    return (frame) => {
        const position = (frame - blockFrames / 2) / blockFrames;
        const before = Math.floor(position);
        if (before < 0) { return gain * curve[0]; }
        if (before >= blocks - 1) { return gain * curve[blocks - 1]; }
        const weight = position - before;
        return gain * (curve[before] * (1 - weight) + curve[before + 1] * weight);
    };
}

/**
 * Process the take into 16-bit blocks: `write` gets an Int32Array of 16-bit values (interleaved) and
 * the frames in it.
 */
async function process16(file, format, frames, { gain, limit }, write) {
    const gainOf = await frameGains(file, format, frames, gain, limit);
    const { channels } = format;
    const dither = ditherSource();
    await readBlocks(file, format, frames, (samples, start, count) => {
        const out = new Int32Array(count * channels);
        for (let f = 0; f < count; f++) {
            const g = gainOf(start + f) * 32768;
            for (let c = 0; c < channels; c++) {
                const i = f * channels + c;
                const value = Math.round(samples[i] * g + dither());
                out[i] = value > 32767 ? 32767 : value < -32768 ? -32768 : value;
            }
        }
        return write(out, count);
    }, limit ? 0.4 : 0, 1);
}

/** Open the take and a new output file; `work` gets them and the format. */
async function withFiles(wavName, outName, work) {
    cancelled = false;
    const root = await navigator.storage.getDirectory();
    // The WAV is read as a File, which does not lock it: the page may still be playing it. The output
    // is written through a sync access handle, which only this worker uses.
    const file = await (await root.getFileHandle(wavName)).getFile();
    const format = await readHeader(file);
    if (format.channels < 1 || format.channels > 2) { throw new Error('only mono and stereo recordings are supported'); }
    const frames = Math.floor(format.dataBytes / (format.bytes * format.channels));
    await root.removeEntry(outName).catch(() => {});
    const output = await (await root.getFileHandle(outName, { create: true })).createSyncAccessHandle();
    try {
        output.truncate(0);
        return await work(file, format, frames, output);
    } catch (error) {
        output.close();
        await root.removeEntry(outName).catch(() => {});
        throw error;
    } finally {
        try { output.close(); } catch { /* closed already */ }
    }
}

async function encode({ wav, out, gain, limit }) {
    await ready;
    const Flac = self.Flac;
    return withFiles(wav, out, async (file, format, frames, output) => {
        const { channels, rate } = format;
        const encoder = Flac.create_libflac_encoder(rate, channels, 16, COMPRESSION_LEVEL, frames, false, BLOCK_SIZE);
        if (!encoder) { throw new Error('the FLAC encoder could not be created'); }
        try {
            let written = 0;
            let info = null;
            const status = Flac.init_encoder_stream(
                encoder,
                (bytes) => {                                 // the encoded stream, in order
                    output.write(bytes, { at: written });
                    written += bytes.length;
                },
                (metadata) => { if (metadata) { info = metadata; } },   // the final stream info, at the end
                false,
            );
            if (status !== 0) { throw new Error(`the FLAC encoder could not start (${status})`); }
            await process16(file, format, frames, { gain, limit }, (samples, count) => {
                if (!Flac.FLAC__stream_encoder_process_interleaved(encoder, samples, count)) {
                    throw new Error('the FLAC encoder failed');
                }
            });
            if (!Flac.FLAC__stream_encoder_finish(encoder)) { throw new Error('the FLAC encoder could not finish'); }

            // A stream encoder cannot go back to fill in what it only knew at the end: the smallest and
            // largest frame, and the MD5 of the audio. They are in the stream info at bytes 12..17 and 26..41.
            if (info) {
                const patch = new Uint8Array(3);
                const put = (at, bytes) => output.write(bytes, { at });
                patch.set([info.min_framesize >> 16, (info.min_framesize >> 8) & 0xff, info.min_framesize & 0xff]);
                put(12, patch.slice());
                patch.set([info.max_framesize >> 16, (info.max_framesize >> 8) & 0xff, info.max_framesize & 0xff]);
                put(15, patch.slice());
                if (/^[0-9a-f]{32}$/i.test(info.md5sum ?? '')) { put(26, hexToBytes(info.md5sum)); }
            }
            output.flush();
            return written;
        } finally {
            Flac.FLAC__stream_encoder_delete(encoder);
        }
    });
}

async function render({ wav, out, gain, limit }) {
    return withFiles(wav, out, async (file, format, frames, output) => {
        const { channels, rate } = format;
        const dataBytes = frames * channels * 2;
        let at = 44;
        await process16(file, format, frames, { gain, limit }, (samples) => {
            const bytes = new Uint8Array(Int16Array.from(samples).buffer);
            if (output.write(bytes, { at }) !== bytes.length) { throw new Error('the disk is full'); }
            at += bytes.length;
        });
        output.write(wavHeader({ rate, channels, bits: 16, dataBytes }), { at: 0 });
        output.flush();
        return at;
    });
}

self.onmessage = async (event) => {
    const { type } = event.data;
    if (type === 'CANCEL') { cancelled = true; return; }
    if (type !== 'ENCODE' && type !== 'RENDER') { return; }
    try {
        const bytes = await (type === 'ENCODE' ? encode(event.data) : render(event.data));
        self.postMessage({ type: 'DONE', bytes });
    } catch (error) {
        if (error.message === 'cancelled') { self.postMessage({ type: 'CANCELLED' }); }
        else { self.postMessage({ type: 'ERROR', message: error.message || String(error) }); }
    }
};
