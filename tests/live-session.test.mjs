// node tests/live-session.test.mjs
// Runs js/live-session.js with a stand-in microphone and a stand-in analysis worker (the real
// LiveAnalyser on a model that always sees a 440 Hz peak): blocks in, tracked frames out, through a
// pause, a key change (rebuild) and the finish.

import { LiveSession } from '../js/live-session.js';
import { LiveAnalyser } from '../worker/live-analyser.js';
import { N_BINS, WINDOW_TRIM_FRAMES, FRAME_DURATION, BINS_PER_OCTAVE, F_MIN } from '../constants.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

const BIN_440 = BINS_PER_OCTAVE * Math.log2(440 / F_MIN);      // 144, on the grid
const model = {
    windowSamples: 43844, windowFrames: 172, bins: N_BINS, usableFrames: 172 - 2 * WINDOW_TRIM_FRAMES,
    async inferWindow() {
        const out = new Float32Array(172 * N_BINS);
        for (let f = 0; f < 172; f++) {
            out[f * N_BINS + BIN_440] = 0.9;
            out[f * N_BINS + BIN_440 - 1] = 0.3;
            out[f * N_BINS + BIN_440 + 1] = 0.3;
        }
        return out;
    },
};

class FakeWorker {
    onmessage = null;
    sent = [];
    #analyser = null;
    #reply(message) { setTimeout(() => this.onmessage?.({ data: message }), 0); }
    postMessage(message) {
        this.sent.push(message.type);
        switch (message.type) {
            case 'LIVE_START':
                this.#analyser = new LiveAnalyser(model, (m) => this.#reply(m), message.inputRate, message.channels);
                break;
            case 'LIVE_AUDIO':
                this.#analyser.push(new Float32Array(message.samples));
                this.#analyser.kick();
                break;
            case 'LIVE_STOP':
                this.#analyser.finish().then((r) => this.#reply({ type: 'LIVE_DONE', frames: r.frames, samples: r.samples }));
                break;
            case 'LIVE_ABORT':
                this.#analyser?.abort();
                break;
        }
    }
}

const RATE = 48000;
const microphone = { rate: RATE, channels: 2, onBlock: null };
const worker = new FakeWorker();
let updates = 0;
const errors = [];
const options = { key: 'none', keys: [], smoothness: 1 };
const session = new LiveSession({
    worker, microphone, record: false,
    options: () => options,
    onUpdate: () => { updates++; },
    onStatus: () => {},
    onError: (message) => errors.push(message),
});
await session.begin();
check('the microphone is connected', typeof microphone.onBlock === 'function');

function block(frames) {
    const out = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) { out[2 * i] = 0.1; out[2 * i + 1] = 0.1; }
    return out;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Four seconds, one block of 4096 frames at a time.
let sent = 0;
for (let i = 0; i < 47; i++) { microphone.onBlock(block(4096)); sent += 4096; await sleep(2); }
await sleep(50);
check('frames were tracked while the audio was coming in', session.frames > 100 && updates > 0, `${session.frames} frames, ${updates} updates`);
const beforePause = session.frames;

// Paused: blocks are dropped, nothing reaches the worker.
await session.pause();
const audioSent = worker.sent.filter((t) => t === 'LIVE_AUDIO').length;
for (let i = 0; i < 5; i++) { microphone.onBlock(block(4096)); }
check('paused: blocks are not forwarded', worker.sent.filter((t) => t === 'LIVE_AUDIO').length === audioSent);
await session.resume();
for (let i = 0; i < 10; i++) { microphone.onBlock(block(4096)); sent += 4096; await sleep(2); }

// A key change in the middle of the session: rebuild from the stored peaks, then carry on.
const frameBeforeRebuild = session.frames;
options.key = '3b';
session.rebuild();
for (let i = 0; i < 5; i++) { microphone.onBlock(block(4096)); sent += 4096; await sleep(2); }

const result = await session.finish();
const expectedFrames = Math.ceil(Math.floor(sent * 22050 / RATE) / 256);
check('finish: every frame was analysed', result.frames === expectedFrames && session.frames === expectedFrames,
    `${result.frames} vs ${expectedFrames}`);
check('frames kept coming after the pause', result.frames > beforePause);
check('frames kept coming after the rebuild', result.frames > frameBeforeRebuild);
check('every frame has its detection stored', session.store.count === result.frames, `${session.store.count} peaks`);
check('the stored detections are at 440 Hz', Array.from(session.store.toPeaks().frequency.subarray(0, 20)).every((f) => Math.abs(f - 440) < 0.01));
const snapshot = session.snapshot();
check('pitch tracks were found', snapshot.samples.count > result.frames * 0.9, `${snapshot.samples.count} samples`);
check('drift of a note on the grid is about 0 in 3b... or a finite number', snapshot.keyDrift.some((d) => Number.isFinite(d)), `${snapshot.keyDrift.filter(Number.isFinite).length} fits`);
check('no errors', errors.length === 0, errors.join('; '));
check('worker was told to stop', worker.sent.includes('LIVE_STOP'));

// A second session aborts cleanly.
const second = new LiveSession({ worker: new FakeWorker(), microphone, record: false, options: () => options, onUpdate() {}, onStatus() {}, onError() {} });
await second.begin();
second.abort();
check('abort detaches the microphone', microphone.onBlock === null);

process.exit(failures ? 1 : 0);
