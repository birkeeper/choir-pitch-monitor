// LIBFLAC=/path/to/libflacjs/dist/libflac.js node tests/take-pipeline.test.mjs
// Runs worker/recorder-worker.js and worker/flac-worker.js against an in-memory stand-in for the
// origin private file system: record a take in pieces with a pause and a resume, check the WAV file
// after each, convert it to FLAC and decode that with libFLAC. Every sample must come back.

import { createRequire } from 'node:module';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

// --- a small origin private file system ---------------------------------------------------------

const entries = new Map();      // name -> {data:Uint8Array, size, locked, modified}

class SyncHandle {
    constructor(entry) { this.entry = entry; this.open = true; }
    #check() { if (!this.open) { throw new Error('the handle is closed'); } }
    read(buffer, { at = 0 } = {}) {
        this.#check();
        const count = Math.max(0, Math.min(buffer.byteLength, this.entry.size - at));
        new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).set(this.entry.data.subarray(at, at + count));
        return count;
    }
    write(buffer, { at = 0 } = {}) {
        this.#check();
        const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        if (at + bytes.length > this.entry.data.length) {
            const grown = new Uint8Array(Math.max(this.entry.data.length * 2, at + bytes.length));
            grown.set(this.entry.data);
            this.entry.data = grown;
        }
        this.entry.data.set(bytes, at);
        this.entry.size = Math.max(this.entry.size, at + bytes.length);
        this.entry.modified = Date.now();
        return bytes.length;
    }
    truncate(size) { this.#check(); this.entry.size = size; }
    flush() { this.#check(); }
    close() { this.#check(); this.open = false; this.entry.locked = false; }
}

class FileHandle {
    kind = 'file';
    constructor(name) { this.name = name; }
    async createSyncAccessHandle() {
        const entry = entries.get(this.name);
        if (entry.locked) { throw new DOMException('locked', 'NoModificationAllowedError'); }
        entry.locked = true;
        return new SyncHandle(entry);
    }
    async getFile() {
        const entry = entries.get(this.name);
        return new File([entry.data.slice(0, entry.size)], this.name, { lastModified: entry.modified });
    }
}

const directory = {
    async getFileHandle(name, { create = false } = {}) {
        if (!entries.has(name)) {
            if (!create) { throw new DOMException('not found', 'NotFoundError'); }
            entries.set(name, { data: new Uint8Array(1024), size: 0, locked: false, modified: Date.now() });
        }
        return new FileHandle(name);
    },
    async removeEntry(name) {
        if (!entries.has(name)) { throw new DOMException('not found', 'NotFoundError'); }
        if (entries.get(name).locked) { throw new DOMException('locked', 'NoModificationAllowedError'); }
        entries.delete(name);
    },
};

Object.defineProperty(globalThis, 'navigator', { value: { storage: { getDirectory: async () => directory } }, configurable: true });
const posted = [];
globalThis.self = globalThis;
globalThis.postMessage = (message) => posted.push(message);

// The FLAC worker is a classic worker that importScripts the vendored libFLAC. Here importScripts
// requires it, and node must read the .wasm itself (the library would otherwise fetch() a path).
const here = new URL('.', import.meta.url);
globalThis.location = { href: new URL('../worker/flac-worker.js', here).href };
delete globalThis.fetch;
globalThis.importScripts = (relative) => {
    const path = new URL(relative, globalThis.location.href).pathname;
    // While the library loads it must not see importScripts, or it takes node for a web worker.
    const shim = globalThis.importScripts;
    delete globalThis.importScripts;
    try { globalThis.Flac = createRequire(import.meta.url)(path); } finally { globalThis.importScripts = shim; }
};

// --- run the two workers --------------------------------------------------------------------------

await import('../worker/recorder-worker.js');
const recorder = globalThis.onmessage;
await import('../worker/flac-worker.js');
const converter = globalThis.onmessage;

let id = 0;
async function ask(type, extra = {}) {
    const request = ++id;
    posted.length = 0;
    await recorder({ data: { id: request, type, ...extra } });
    const reply = posted.find((message) => message.id === request);
    if (reply?.error) { throw new Error(reply.error); }
    return reply;
}

function lcg(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }
const random = lcg(11);
const RATE = 44100;
const CHANNELS = 2;
function piece(from, frames) {
    const out = new Int16Array(frames * CHANNELS);
    for (let i = 0; i < frames; i++) {
        const t = (from + i) / RATE;
        const voice = Math.sin(2 * Math.PI * 196 * t) + 0.5 * Math.sin(2 * Math.PI * 247 * t);
        out[2 * i] = Math.round(5000 * voice + (random() - 0.5) * 40);
        out[2 * i + 1] = Math.round(3500 * voice + (random() - 0.5) * 40);
    }
    return out;
}

const NAME = 'take-test.wav';
const all = [];
async function write(frames) {
    const samples = piece(all.reduce((n, p) => n + p.length / CHANNELS, 0), frames);
    all.push(samples);
    await recorder({ data: { samples: samples.buffer.slice(0) } });
}

function readWavHeader(file) {
    return file.slice(0, 44).arrayBuffer().then((buffer) => {
        const view = new DataView(buffer);
        const text = (at) => String.fromCharCode(...new Uint8Array(buffer, at, 4));
        return {
            riff: text(0), wave: text(8), fmt: text(12), data: text(36),
            riffSize: view.getUint32(4, true), channels: view.getUint16(22, true), rate: view.getUint32(24, true),
            bits: view.getUint16(34, true), dataSize: view.getUint32(40, true),
        };
    });
}

await ask('START', { rate: RATE, channels: CHANNELS, name: NAME });
for (let i = 0; i < 5; i++) { await write(4096); }

// Pause: the file must be a complete WAV of what has been written, readable while paused.
const paused = await ask('PAUSE');
const pausedFile = await (await directory.getFileHandle(NAME)).getFile();
const pausedHeader = await readWavHeader(pausedFile);
check('paused: frames reported', paused.frames === 5 * 4096, `${paused.frames}`);
check('paused: WAV header describes the audio so far',
    pausedHeader.riff === 'RIFF' && pausedHeader.wave === 'WAVE' && pausedHeader.fmt === 'fmt ' && pausedHeader.data === 'data'
    && pausedHeader.channels === CHANNELS && pausedHeader.rate === RATE && pausedHeader.bits === 16
    && pausedHeader.dataSize === 5 * 4096 * 4 && pausedHeader.riffSize === 36 + pausedHeader.dataSize
    && pausedFile.size === 44 + pausedHeader.dataSize);

// While paused no audio is written (the page drops it, and the worker has no file open).
await write(1000); all.pop();                      // a stray block after the pause is ignored
const stillPaused = await (await directory.getFileHandle(NAME)).getFile();
check('paused: a stray block is not written', stillPaused.size === pausedFile.size);

await ask('RESUME');
for (let i = 0; i < 3; i++) { await write(4096); }
await write(1234);                                  // an odd last piece
const finished = await ask('FINISH');
const file = await (await directory.getFileHandle(NAME)).getFile();
const total = all.reduce((n, p) => n + p.length / CHANNELS, 0);
const header = await readWavHeader(file);
check('finished: frames reported', finished.frames === total, `${finished.frames} vs ${total}`);
check('finished: header sizes', header.dataSize === total * 4 && file.size === 44 + total * 4);

const wav = new Int16Array(await file.slice(44).arrayBuffer());
let same = wav.length === total * CHANNELS;
let at = 0;
for (const samples of all) {
    for (let i = 0; same && i < samples.length; i++) { if (wav[at + i] !== samples[i]) { same = false; } }
    at += samples.length;
}
check('finished: the samples are exactly what was written, across the pause', same);

// --- FLAC ---------------------------------------------------------------------------------------------

posted.length = 0;
await converter({ data: { type: 'ENCODE', wav: NAME, flac: 'take-test.flac' } });
const done = posted.find((message) => message.type === 'DONE');
check('FLAC worker reports done', Boolean(done), JSON.stringify(posted.find((m) => m.type === 'ERROR') ?? ''));
const flacFile = await (await directory.getFileHandle('take-test.flac')).getFile();
check('the WAV was readable and the FLAC is smaller', flacFile.size > 100 && flacFile.size < file.size, `${flacFile.size} of ${file.size} bytes`);
check('the WAV file is still there and unlocked', !entries.get(NAME).locked);

if (process.env.LIBFLAC) {
    const Flac = createRequire(import.meta.url)(process.env.LIBFLAC);
    await new Promise((resolve) => { if (Flac.isReady()) { resolve(); } else { Flac.on('ready', resolve); } });
    const bytes = new Uint8Array(await flacFile.arrayBuffer());
    const decoder = Flac.create_libflac_decoder(true);
    let position = 0;
    const channelData = [[], []];
    const errors = [];
    let info = null;
    Flac.init_decoder_stream(
        decoder,
        (count) => {
            const chunk = bytes.subarray(position, position + count);
            position += chunk.length;
            return { buffer: chunk, readDataLength: chunk.length, error: false };
        },
        (data) => data.forEach((channel, c) => {
            const view = new DataView(channel.buffer, channel.byteOffset, channel.byteLength);
            for (let i = 0; i < channel.length; i += 2) { channelData[c].push(view.getInt16(i, true)); }
        }),
        (code, description) => errors.push(`${code} ${description}`),
        (metadata) => { if (metadata) { info = metadata; } },
        false,
    );
    Flac.FLAC__stream_decoder_process_until_end_of_stream(decoder);
    if (!Flac.FLAC__stream_decoder_finish(decoder)) { errors.push('MD5 signature mismatch'); }
    Flac.FLAC__stream_decoder_delete(decoder);
    let exact = errors.length === 0 && channelData[0].length === total;
    for (let i = 0; exact && i < total; i++) {
        if (channelData[0][i] !== wav[2 * i] || channelData[1][i] !== wav[2 * i + 1]) { exact = false; }
    }
    check('libFLAC decodes the FLAC to exactly the recorded samples', exact, errors.join('; '));
    check('stream info: rate, channels, length, frame sizes',
        info?.sampleRate === RATE && info?.channels === CHANNELS && info?.total_samples === total
        && info?.min_framesize > 0 && info?.max_framesize >= info?.min_framesize,
        JSON.stringify(info && { r: info.sampleRate, c: info.channels, t: info.total_samples, min: info.min_framesize, max: info.max_framesize }));
} else {
    console.log('skip libFLAC decoding (LIBFLAC not set)');
}

process.exit(failures ? 1 : 0);
