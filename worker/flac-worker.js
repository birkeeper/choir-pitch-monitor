// Converts the take's WAV file in the origin private file system into a FLAC file, in blocks, so a
// take of any length needs only a few blocks of memory. The encoding is done by libFLAC, the
// reference encoder, as WebAssembly (libraries/libflac, from libflacjs), at level 5: files within
// about 1% of the size of level 8, in a quarter of the time.
//
// This is a classic worker (not a module): the library is a plain script that importScripts loads.
//
// Messages in: {type:'ENCODE', wav, flac} (file names), {type:'CANCEL'}. Out: {type:'PROGRESS', fraction},
// {type:'DONE', bytes}, {type:'ERROR', message} (or {type:'CANCELLED'}).

// The library looks for its .wasm next to itself unless told where.
self.FLAC_SCRIPT_LOCATION = new URL('../libraries/libflac/', self.location.href).href;
importScripts('../libraries/libflac/libflac.min.wasm.js');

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
    if (text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE' || text(12, 4) !== 'fmt ' || text(36, 4) !== 'data'
        || view.getUint16(20, true) !== 1 || view.getUint16(34, true) !== 16) {
        throw new Error('the recording is not a 16-bit WAV file');
    }
    return {
        channels: view.getUint16(22, true),
        rate: view.getUint32(24, true),
        dataBytes: view.getUint32(40, true),
    };
}

// Frames read at a time: about a megabyte of stereo audio.
const READ_FRAMES = BLOCK_SIZE * 64;

function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) { out[i] = parseInt(hex.substr(2 * i, 2), 16); }
    return out;
}

// The WAV is read as a File, which does not lock it: the page may still be playing it. The FLAC is
// written through a sync access handle, which only this worker uses.
async function encode(wavName, flacName) {
    cancelled = false;
    await ready;
    const Flac = self.Flac;
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle(wavName)).getFile();
    let output = null;
    let encoder = 0;
    try {
        const { channels, rate, dataBytes } = await readHeader(file);
        if (channels < 1 || channels > 2) { throw new Error('only mono and stereo recordings are supported'); }
        const frames = Math.floor(dataBytes / (2 * channels));
        await root.removeEntry(flacName).catch(() => {});
        output = await (await root.getFileHandle(flacName, { create: true })).createSyncAccessHandle();
        output.truncate(0);

        encoder = Flac.create_libflac_encoder(rate, channels, 16, COMPRESSION_LEVEL, frames, false, BLOCK_SIZE);
        if (!encoder) { throw new Error('the FLAC encoder could not be created'); }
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

        let lastReport = 0;
        for (let start = 0; start < frames; start += READ_FRAMES) {
            if (cancelled) { throw new Error('cancelled'); }
            const count = Math.min(READ_FRAMES, frames - start);
            const bytes = await file.slice(44 + start * channels * 2, 44 + (start + count) * channels * 2).arrayBuffer();
            const samples = Int32Array.from(new Int16Array(bytes));
            if (!Flac.FLAC__stream_encoder_process_interleaved(encoder, samples, count)) {
                throw new Error('the FLAC encoder failed');
            }
            const now = performance.now();
            if (now - lastReport > 200) {
                lastReport = now;
                self.postMessage({ type: 'PROGRESS', fraction: (start + count) / frames });
                // Let a CANCEL message in.
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }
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
        if (encoder) { Flac.FLAC__stream_encoder_delete(encoder); }
        output?.close();
    }
}

self.onmessage = async (event) => {
    if (event.data.type === 'CANCEL') { cancelled = true; return; }
    if (event.data.type !== 'ENCODE') { return; }
    try {
        const bytes = await encode(event.data.wav, event.data.flac);
        self.postMessage({ type: 'DONE', bytes });
    } catch (error) {
        if (error.message === 'cancelled') { self.postMessage({ type: 'CANCELLED' }); }
        else { self.postMessage({ type: 'ERROR', message: error.message || String(error) }); }
    }
};
