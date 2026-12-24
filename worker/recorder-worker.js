// Writes a take to a WAV file in the origin private file system, as it is recorded.
//
// The file lives on disk, not in memory, so a take of half an hour (hundreds of megabytes) costs the
// page nothing. The audio is 24-bit integer at the rate the microphone delivered, interleaved: it
// arrives as an Int32Array of 24-bit values and is packed into 3 bytes a sample here. The header is
// written first with sizes of zero and patched at every pause and at the end, when the file is closed
// so that the page can read it (playback, FLAC); a resume reopens it and carries on at the end.
//
// The levels of the take (the highest peak and the voice level without claps, worker/take-gain.js)
// are measured on the way, so that they are ready the moment the take is paused or finished.
//
// Requests have an id and are answered {id, ok:true, ...} or {id, error}. Audio blocks are messages
// without an id; a failed write is reported unasked as {type:'WRITE_ERROR'}.

import './take-gain.js';

const { TakeLevels, wavHeader } = globalThis.TakeGain;
const BYTES = 3;                  // per sample
const FULL_SCALE = 8388608;       // 2^23

let fileName = '';
let directory = null;
let fileHandle = null;
let handle = null;        // the sync access handle, while open
let offset = 0;           // bytes written, header included
let rate = 0;
let channels = 0;
let failed = false;
let levels = null;

function header(dataBytes) {
    return wavHeader({ rate, channels, bits: 8 * BYTES, dataBytes });
}

/** 24-bit values to little-endian 3-byte samples. */
function pack(samples) {
    const out = new Uint8Array(samples.length * BYTES);
    for (let i = 0, at = 0; i < samples.length; i++, at += BYTES) {
        const value = samples[i];
        out[at] = value & 0xff;
        out[at + 1] = (value >> 8) & 0xff;
        out[at + 2] = (value >> 16) & 0xff;
    }
    return out;
}

function frames() { return (offset - 44) / (BYTES * channels); }

/** Make the file a valid WAV of what has been written so far, and let go of it. */
function close() {
    if (!handle) { return; }
    handle.write(header(offset - 44), { at: 0 });
    handle.flush();
    handle.close();
    handle = null;
}

async function request(type, data) {
    switch (type) {
        case 'START': {
            fileName = data.name;
            rate = data.rate;
            channels = data.channels;
            failed = false;
            levels = new TakeLevels(rate, channels);
            directory = await navigator.storage.getDirectory();
            await directory.removeEntry(fileName).catch(() => {});
            fileHandle = await directory.getFileHandle(fileName, { create: true });
            handle = await fileHandle.createSyncAccessHandle();
            handle.truncate(0);
            handle.write(header(0), { at: 0 });
            offset = 44;
            return {};
        }
        case 'PAUSE':
        case 'FINISH':
            close();
            return { bytes: offset, frames: frames(), levels: levels.levels() };
        case 'RESUME':
            if (!handle) { handle = await fileHandle.createSyncAccessHandle(); }
            return {};
        case 'DISCARD':
            close();
            await directory?.removeEntry(fileName).catch(() => {});
            return {};
        default:
            throw new Error(`unknown request ${type}`);
    }
}

self.onmessage = async (event) => {
    const { id, type } = event.data;
    if (id === undefined) {
        // An audio block.
        if (!handle || failed) { return; }
        try {
            const samples = new Int32Array(event.data.samples);
            levels.add(samples, 1 / FULL_SCALE);
            const bytes = pack(samples);
            const written = handle.write(bytes, { at: offset });
            if (written !== bytes.length) { throw new Error('the disk is full'); }
            offset += written;
        } catch (error) {
            failed = true;
            self.postMessage({ type: 'WRITE_ERROR', message: error.message || String(error) });
        }
        return;
    }
    try {
        self.postMessage({ id, ok: true, ...(await request(type, event.data)) });
    } catch (error) {
        self.postMessage({ id, error: error.message || String(error) });
    }
};
