// node tests/live-analyser.test.mjs
// Checks worker/live-analyser.js with a stand-in model that copies the sample at the start of each frame
// into the output. Whatever the window placement and chunking, frame f must come out as the signal's
// sample at f * HOP_LENGTH, every frame must arrive exactly once, in order, and the count must match
// what analysing the whole signal gives.

import { LiveAnalyser } from '../worker/live-analyser.js';
import { Resampler } from '../worker/resampler.js';
import { HOP_LENGTH, WINDOW_TRIM_FRAMES, SAMPLE_RATE } from '../constants.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

const BINS = 3;
const model = {
    windowSamples: 43844,
    windowFrames: 172,
    bins: BINS,
    usableFrames: 172 - 2 * WINDOW_TRIM_FRAMES,
    delay: 0,
    windows: [],
    async inferWindow(window) {
        this.windows.push(window.slice());
        if (this.delay) { await new Promise((resolve) => setTimeout(resolve, this.delay)); }
        const out = new Float32Array(172 * BINS);
        for (let f = 0; f < 172; f++) {
            const value = window[f * HOP_LENGTH] ?? 0;
            for (let b = 0; b < BINS; b++) { out[f * BINS + b] = value + b; }
        }
        return out;
    },
};

async function run({ inRate, channels, seconds, block, delay, lateModel }) {
    model.windows = [];
    model.delay = delay;
    const messages = [];
    const analyser = new LiveAnalyser(lateModel ? null : model, (message) => messages.push(message), inRate, channels);

    const frames = Math.round(inRate * seconds);
    const mono = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
        mono[i] = 0.4 * Math.sin(2 * Math.PI * 330 * i / inRate) + 0.2 * Math.sin(2 * Math.PI * 1234 * i / inRate);
    }
    // Interleave; the second channel is identical, so the average is the same signal.
    const interleaved = new Float32Array(frames * channels);
    for (let i = 0; i < frames; i++) { for (let c = 0; c < channels; c++) { interleaved[i * channels + c] = mono[i]; } }

    for (let at = 0; at < frames; at += block) {
        analyser.push(interleaved.subarray(at * channels, Math.min(frames, at + block) * channels));
        analyser.kick();
        // Let the audio "arrive in real time" a little, so inference interleaves with input.
        if ((at / block) % 5 === 0) { await new Promise((resolve) => setTimeout(resolve, 1)); }
        if (lateModel && at > frames / 3) { analyser.setModel(model); }
    }
    if (lateModel) { analyser.setModel(model); }
    const result = await analyser.finish();

    // Reference: resample the whole signal at once.
    const resampler = new Resampler(inRate, SAMPLE_RATE);
    const a = resampler.process(mono);
    const b = resampler.flush();
    const reference = new Float32Array(a.length + b.length);
    reference.set(a); reference.set(b, a.length);

    const got = messages.filter((m) => m.type === 'FRAMES');
    let next = 0;
    let contiguous = true;
    let worst = 0;
    for (const message of got) {
        if (message.start !== next) { contiguous = false; }
        for (let f = 0; f < message.count; f++) {
            const frame = message.start + f;
            const expected = reference[frame * HOP_LENGTH] ?? 0;
            for (let bin = 0; bin < BINS; bin++) {
                worst = Math.max(worst, Math.abs(message.salience[f * BINS + bin] - (expected + bin)));
            }
        }
        next = message.start + message.count;
    }
    return { result, reference, got, next, contiguous, worst, windows: model.windows.length };
}

for (const options of [
    { inRate: 44100, channels: 1, seconds: 12, block: 4096, delay: 0 },
    { inRate: 48000, channels: 2, seconds: 12, block: 4096, delay: 0 },
    { inRate: 48000, channels: 1, seconds: 9, block: 1000, delay: 8 },        // inference slower than audio
    { inRate: 48000, channels: 2, seconds: 5, block: 4096, delay: 0, lateModel: true },   // model loads late
    { inRate: 48000, channels: 1, seconds: 0.05, block: 4096, delay: 0 },     // shorter than a window
]) {
    const label = `${options.inRate} Hz ${options.channels}ch ${options.seconds}s block ${options.block}${options.delay ? ' slow' : ''}${options.lateModel ? ' late model' : ''}`;
    const r = await run(options);
    const expectedFrames = Math.ceil(r.reference.length / HOP_LENGTH);
    check(`${label}: frame count`, r.result.frames === expectedFrames && r.next === expectedFrames,
        `${r.next} sent, ${r.result.frames} reported, ${expectedFrames} expected`);
    check(`${label}: frames in order, none missing or repeated`, r.contiguous);
    check(`${label}: values at the right frames`, r.worst < 1e-5, `max difference ${r.worst.toExponential(1)}`);
    const biggest = Math.max(...r.got.map((m) => m.count));
    console.log(`     ${r.windows} windows, largest chunk ${biggest} frames`);
}

process.exit(failures ? 1 : 0);
