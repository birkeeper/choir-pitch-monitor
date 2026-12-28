// LIBFLAC=/path/to/libflacjs/dist/libflac.js node tests/take-pipeline.test.mjs
// Runs worker/recorder-worker.js and worker/flac-worker.js against an in-memory stand-in for the
// origin private file system: record a 24-bit take in pieces with a pause and a resume, check the WAV
// file and the levels after each, convert it to a 16-bit FLAC and decode that with libFLAC (every
// sample must come back within the dither), and make the louder copies to play: their peaks must be
// at the ceiling and never above it.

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

// The FLAC worker is a classic worker that importScripts the vendored libFLAC and take-gain.js. Here importScripts
// requires it, and node must read the .wasm itself (the library would otherwise fetch() a path).
const here = new URL('.', import.meta.url);
globalThis.location = { href: new URL('../worker/flac-worker.js', here).href };
delete globalThis.fetch;
globalThis.importScripts = (relative) => {
    const path = new URL(relative, globalThis.location.href).pathname;
    // While the library loads it must not see importScripts, or it takes node for a web worker.
    const shim = globalThis.importScripts;
    delete globalThis.importScripts;
    // libFLAC exports itself; take-gain.js sets globalThis.TakeGain on its own.
    try {
        const loaded = createRequire(import.meta.url)(path);
        if (path.includes('libflac')) { globalThis.Flac = loaded; }
    } finally { globalThis.importScripts = shim; }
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
// 24-bit values: singing at about -16 dBFS, and a clap (a decaying burst of noise) where asked.
function piece(from, frames, clapAt = -1) {
    const out = new Int32Array(frames * CHANNELS);
    for (let i = 0; i < frames; i++) {
        const t = (from + i) / RATE;
        const voice = Math.sin(2 * Math.PI * 196 * t) + 0.5 * Math.sin(2 * Math.PI * 247 * t);
        const clap = clapAt >= 0 && i >= clapAt ? 7e6 * (2 * random() - 1) * Math.exp(-(i - clapAt) / 600) : 0;
        out[2 * i] = Math.round(5000 * 256 * voice + clap + (random() - 0.5) * 40 * 256);
        out[2 * i + 1] = Math.round(3500 * 256 * voice + 0.8 * clap + (random() - 0.5) * 40 * 256);
    }
    return out;
}

const NAME = 'take-test.wav';
const all = [];
async function write(frames, clapAt = -1) {
    const samples = piece(all.reduce((n, p) => n + p.length / CHANNELS, 0), frames, clapAt);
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

const peakOf = (pieces) => Math.max(...pieces.map((p) => p.reduce((m, v) => Math.max(m, Math.abs(v)), 0))) / 8388608;

await ask('START', { rate: RATE, channels: CHANNELS, name: NAME });
for (let i = 0; i < 5; i++) { await write(4096); }

// Pause: the file must be a complete WAV of what has been written, readable while paused.
const paused = await ask('PAUSE');
const pausedFile = await (await directory.getFileHandle(NAME)).getFile();
const pausedHeader = await readWavHeader(pausedFile);
check('paused: frames reported', paused.frames === 5 * 4096, `${paused.frames}`);
check('paused: WAV header describes the audio so far',
    pausedHeader.riff === 'RIFF' && pausedHeader.wave === 'WAVE' && pausedHeader.fmt === 'fmt ' && pausedHeader.data === 'data'
    && pausedHeader.channels === CHANNELS && pausedHeader.rate === RATE && pausedHeader.bits === 24
    && pausedHeader.dataSize === 5 * 4096 * 6 && pausedHeader.riffSize === 36 + pausedHeader.dataSize
    && pausedFile.size === 44 + pausedHeader.dataSize);
check('paused: levels so far, singing only (voice = peak)',
    Math.abs(paused.levels.peak - peakOf(all)) < 1e-9 && Math.abs(20 * Math.log10(paused.levels.voice / paused.levels.peak)) < 0.3,
    `${(20 * Math.log10(paused.levels.peak)).toFixed(2)} / ${(20 * Math.log10(paused.levels.voice)).toFixed(2)} dBFS`);

// While paused no audio is written (the page drops it, and the worker has no file open).
await write(1000); all.pop();                      // a stray block after the pause is ignored
const stillPaused = await (await directory.getFileHandle(NAME)).getFile();
check('paused: a stray block is not written', stillPaused.size === pausedFile.size);

await ask('RESUME');
for (let i = 0; i < 3; i++) { await write(4096, i === 1 ? 1000 : -1); }   // a clap in the middle one
await write(1234);                                  // an odd last piece
const finished = await ask('FINISH');
const file = await (await directory.getFileHandle(NAME)).getFile();
const total = all.reduce((n, p) => n + p.length / CHANNELS, 0);
const header = await readWavHeader(file);
check('finished: frames reported', finished.frames === total, `${finished.frames} vs ${total}`);
check('finished: header sizes', header.dataSize === total * 6 && file.size === 44 + total * 6);
check('finished: the clap is the peak, and left out of the voice level',
    Math.abs(finished.levels.peak - peakOf(all)) < 1e-9 && finished.levels.peak > 0.5
    && Math.abs(20 * Math.log10(finished.levels.voice / paused.levels.voice)) < 1,   // the clap's decay counts a little
    `${(20 * Math.log10(finished.levels.peak)).toFixed(2)} / ${(20 * Math.log10(finished.levels.voice)).toFixed(2)} dBFS`);

const bytes24 = new Uint8Array(await file.slice(44).arrayBuffer());
const wav = new Int32Array(bytes24.length / 3);
for (let i = 0; i < wav.length; i++) {
    wav[i] = ((bytes24[3 * i + 2] << 24) | (bytes24[3 * i + 1] << 16) | (bytes24[3 * i] << 8)) >> 8;
}
let same = wav.length === total * CHANNELS;
let at = 0;
for (const samples of all) {
    for (let i = 0; same && i < samples.length; i++) { if (wav[at + i] !== samples[i]) { same = false; } }
    at += samples.length;
}
check('finished: the samples are exactly what was written, across the pause', same);

// --- FLAC ---------------------------------------------------------------------------------------------

posted.length = 0;
await converter({ data: { type: 'ENCODE', wav: NAME, out: 'take-test.flac', gain: 1, limit: false } });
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
    // 16 bits with dither: within 1.5 LSB of the 24-bit sample.
    let close = errors.length === 0 && channelData[0].length === total;
    for (let i = 0; close && i < total; i++) {
        for (let c = 0; c < 2; c++) {
            if (Math.abs(channelData[c][i] - wav[2 * i + c] / 256) > 1.5) { close = false; }
        }
    }
    check('libFLAC decodes the FLAC to the recorded samples, within the dither', close, errors.join('; '));
    check('stream info: rate, channels, length, frame sizes',
        info?.sampleRate === RATE && info?.channels === CHANNELS && info?.total_samples === total
        && info?.min_framesize > 0 && info?.max_framesize >= info?.min_framesize,
        JSON.stringify(info && { r: info.sampleRate, c: info.channels, t: info.total_samples, min: info.min_framesize, max: info.max_framesize }));
} else {
    console.log('skip libFLAC decoding (LIBFLAC not set)');
}

// --- copies to play ---------------------------------------------------------------------------------

const { chooseGain, CEILING } = globalThis.TakeGain;
async function renderCopy(out, gain, limit) {
    posted.length = 0;
    await converter({ data: { type: 'RENDER', wav: NAME, out, gain, limit } });
    const error = posted.find((m) => m.type === 'ERROR');
    const copy = await (await directory.getFileHandle(out)).getFile();
    const head = await readWavHeader(copy);
    const samples = new Int16Array(await copy.slice(44).arrayBuffer());
    let peak = 0;
    for (const v of samples) { peak = Math.max(peak, Math.abs(v)); }
    return { error, head, samples, peak };
}
const ceiling16 = CEILING * 32768;

const loud = await renderCopy('take-test-loudness.wav', chooseGain(finished.levels, false), false);
check('loudness copy: a 16-bit WAV of every frame', !loud.error && loud.head.bits === 16
    && loud.head.channels === CHANNELS && loud.head.dataSize === total * CHANNELS * 2 && loud.samples.length === total * CHANNELS,
    loud.error?.message ?? '');
check('loudness copy: the peak (the clap) at -2 dBFS', Math.abs(loud.peak - ceiling16) <= 1.5, `${loud.peak} vs ${ceiling16.toFixed(1)}`);

const clapGain = chooseGain(finished.levels, true);
const claps = await renderCopy('take-test-claps.wav', clapGain, true);
check('claps copy: louder than plain normalisation', clapGain > chooseGain(finished.levels, false) * 2,
    `${(20 * Math.log10(clapGain)).toFixed(1)} dB`);
check('claps copy: nothing above the ceiling', !claps.error && claps.peak <= ceiling16 + 1.5, `${claps.peak} vs ${ceiling16.toFixed(1)}`);
// Away from the clap the singing is only raised: the first pieces (before the clap) scaled by the gain.
let singingScaled = true;
for (let i = 0; singingScaled && i < 5 * 4096 * CHANNELS; i++) {
    if (Math.abs(claps.samples[i] - (wav[i] / 256) * clapGain) > 2) { singingScaled = false; }
}
check('claps copy: the singing before the clap is just the gain', singingScaled);
check('the copies leave the raw take as it was', !entries.get(NAME).locked
    && (await (await directory.getFileHandle(NAME)).getFile()).size === file.size);

process.exit(failures ? 1 : 0);
