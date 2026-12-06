// LIBFLAC=/path/to/node_modules/libflacjs/dist/libflac.js node tests/flac.test.mjs
// Encodes test signals with worker/flac-encoder.js and decodes them with libFLAC (libflacjs, which is
// not part of the app; install it somewhere and point LIBFLAC at it). The decoder checks every frame's
// CRCs and the stream's structure, and the samples must come back exactly.

import { createRequire } from 'node:module';
import { FlacEncoder, BLOCK_SIZE } from '../worker/flac-encoder.js';
import { Md5 } from '../worker/md5.js';
import { createHash } from 'node:crypto';

const libraryPath = process.env.LIBFLAC;
if (!libraryPath) { console.error('set LIBFLAC to libflacjs/dist/libflac.js'); process.exit(2); }
const Flac = createRequire(import.meta.url)(libraryPath);
await new Promise((resolve) => { if (Flac.isReady()) { resolve(); } else { Flac.on('ready', resolve); } });

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

function lcg(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }

function encodeAll(samples, rate, channels) {
    const encoder = new FlacEncoder(rate, channels);
    const frames = samples.length / channels;
    const parts = [new Uint8Array(42)];
    for (let at = 0; at < frames; at += BLOCK_SIZE) {
        const n = Math.min(BLOCK_SIZE, frames - at);
        parts.push(encoder.encode(samples.subarray(at * channels, (at + n) * channels)));
    }
    const md5 = new Md5();
    md5.update(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
    parts[0] = encoder.header(frames, md5.digest());
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const file = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { file.set(part, offset); offset += part.length; }
    return file;
}

function decodeAll(file) {
    const decoder = Flac.create_libflac_decoder(true);
    let position = 0;
    const channelData = [];
    let info = null;
    const errors = [];
    const status = Flac.init_decoder_stream(
        decoder,
        (bytes) => {
            if (position >= file.length) { return { buffer: new Uint8Array(0), readDataLength: 0, error: false }; }
            const chunk = file.subarray(position, position + bytes);
            position += chunk.length;
            return { buffer: chunk, readDataLength: chunk.length, error: false };
        },
        (data, frame) => {                     // data: one Uint8Array of little-endian samples per channel
            data.forEach((bytes, channel) => {
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                for (let i = 0; i < bytes.length; i += 2) { (channelData[channel] ??= []).push(view.getInt16(i, true)); }
            });
        },
        (code, description) => errors.push(`${code} ${description}`),
        (metadata) => { if (metadata) { info = metadata; } },
        false,
    );
    if (status !== 0) { return { errors: [`init failed ${status}`] }; }
    Flac.FLAC__stream_decoder_process_until_end_of_stream(decoder);
    const md5Matches = Flac.FLAC__stream_decoder_finish(decoder);   // false if the signature does not match
    Flac.FLAC__stream_decoder_delete(decoder);
    if (!md5Matches) { errors.push('MD5 signature mismatch'); }
    return { channelData, info, errors };
}

function roundTrip(name, samples, rate, channels) {
    const file = encodeAll(samples, rate, channels);
    const { channelData, info, errors } = decodeAll(file);
    const frames = samples.length / channels;
    let same = errors.length === 0 && channelData?.length === channels;
    let firstBad = -1;
    for (let c = 0; same && c < channels; c++) {
        if (channelData[c].length !== frames) { same = false; firstBad = -2; break; }
        for (let i = 0; i < frames; i++) {
            if (channelData[c][i] !== samples[i * channels + c]) { same = false; firstBad = i; break; }
        }
    }
    const ratio = file.length / (samples.length * 2);
    check(name, same, same ? `${(100 * ratio).toFixed(1)}% of the WAV` : `errors ${errors.join('; ')} first mismatch ${firstBad}`);
    if (info && same) {
        check(`${name}: stream info`, info.sampleRate === rate && info.channels === channels
            && info.bitsPerSample === 16 && info.total_samples === frames,
            JSON.stringify({ r: info.sampleRate, c: info.channels, b: info.bitsPerSample, t: info.total_samples }));
    }
}

for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100000]) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 31 + 7) & 0xff);
    const md5 = new Md5();
    md5.update(bytes.subarray(0, length >> 1));       // in two pieces
    md5.update(bytes.subarray(length >> 1));
    const mine = Buffer.from(md5.digest()).toString('hex');
    const reference = createHash('md5').update(bytes).digest('hex');
    if (mine !== reference) { failures++; }
    console.log(`${mine === reference ? 'ok  ' : 'FAIL'} md5 of ${length} bytes`);
}

const random = lcg(3);
function choir(frames, channels, rate) {
    const out = new Int16Array(frames * channels);
    for (let i = 0; i < frames; i++) {
        const t = i / rate;
        const voices = Math.sin(2 * Math.PI * 220 * t) + 0.6 * Math.sin(2 * Math.PI * 277.2 * t) + 0.4 * Math.sin(2 * Math.PI * 330 * t);
        for (let c = 0; c < channels; c++) {
            const pan = channels === 2 ? (c === 0 ? 1 : 0.55) : 1;
            out[i * channels + c] = Math.round(4000 * voices * pan + (random() - 0.5) * 60);
        }
    }
    return out;
}

roundTrip('mono 44.1 kHz, several blocks and a short last one', choir(44100 + 1234, 1, 44100), 44100, 1);
roundTrip('stereo 48 kHz', choir(48000 * 2 + 77, 2, 48000), 48000, 2);
roundTrip('stereo, left and right the same (side is zero)', (() => {
    const mono = choir(20000, 1, 48000);
    const out = new Int16Array(40000);
    for (let i = 0; i < 20000; i++) { out[2 * i] = mono[i]; out[2 * i + 1] = mono[i]; }
    return out;
})(), 48000, 2);
roundTrip('silence', new Int16Array(2 * 10000), 48000, 2);
roundTrip('one sample', Int16Array.from([123]), 44100, 1);
roundTrip('exactly one block', choir(BLOCK_SIZE, 2, 44100), 44100, 2);
roundTrip('white noise at full scale', Int16Array.from({ length: 2 * 9000 }, () => Math.round((random() - 0.5) * 65535)), 48000, 2);
roundTrip('extremes: alternating -32768 and 32767', Int16Array.from({ length: 2 * 9000 }, (_, i) => (i % 2 ? 32767 : -32768)), 48000, 2);
roundTrip('opposite channels at full scale (side needs 17 bits)', Int16Array.from({ length: 2 * 9000 }, (_, i) => ((i >> 1) % 7 === 0 ? 0 : (i % 2 ? 32767 : -32768))), 48000, 2);
roundTrip('mono, 300 s: frame numbers need 2 and 3 bytes', choir(48000 * 300, 1, 48000), 48000, 1);
roundTrip('rate 96000', choir(30000, 1, 96000), 96000, 1);

process.exit(failures ? 1 : 0);
