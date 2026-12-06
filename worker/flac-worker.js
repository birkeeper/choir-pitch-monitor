// Converts the take's WAV file in the origin private file system into a FLAC file, in blocks, so a
// take of any length needs only a few blocks of memory.
//
// Messages in: {type:'ENCODE', wav, flac} (file names), {type:'CANCEL'}. Out: {type:'PROGRESS', fraction},
// {type:'DONE', bytes}, {type:'ERROR', message} (or {type:'CANCELLED'}).

import { FlacEncoder, BLOCK_SIZE } from './flac-encoder.js';
import { Md5 } from './md5.js';

let cancelled = false;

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

// Blocks read at a time, so that the file is read in pieces of about a megabyte.
const BLOCKS_PER_READ = 64;

// The WAV is read as a File, which does not lock it: the page may still be playing it. The FLAC is
// written through a sync access handle, which only this worker uses.
async function encode(wavName, flacName) {
    cancelled = false;
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle(wavName)).getFile();
    let output = null;
    try {
        const { channels, rate, dataBytes } = await readHeader(file);
        const frames = dataBytes / (2 * channels);
        await root.removeEntry(flacName).catch(() => {});
        output = await (await root.getFileHandle(flacName, { create: true })).createSyncAccessHandle();
        output.truncate(0);

        const encoder = new FlacEncoder(rate, channels);
        const md5 = new Md5();
        output.write(encoder.header(frames), { at: 0 });
        let written = 42;
        let lastReport = 0;
        const readFrames = BLOCK_SIZE * BLOCKS_PER_READ;
        for (let start = 0; start < frames; start += readFrames) {
            if (cancelled) { throw new Error('cancelled'); }
            const count = Math.min(readFrames, frames - start);
            const bytes = await file.slice(44 + start * channels * 2, 44 + (start + count) * channels * 2).arrayBuffer();
            md5.update(new Uint8Array(bytes));      // the WAV's samples are little-endian, as the signature wants
            const samples = new Int16Array(bytes);
            for (let done = 0; done < count; done += BLOCK_SIZE) {
                const n = Math.min(BLOCK_SIZE, count - done);
                const frame = encoder.encode(samples.subarray(done * channels, (done + n) * channels));
                output.write(frame, { at: written });
                written += frame.length;
            }
            const now = performance.now();
            if (now - lastReport > 200) {
                lastReport = now;
                self.postMessage({ type: 'PROGRESS', fraction: (start + count) / frames });
                // Let a CANCEL message in.
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }
        // The stream info now knows the smallest and largest frame.
        output.write(encoder.header(frames, md5.digest()), { at: 0 });
        output.flush();
        return written;
    } finally {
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
