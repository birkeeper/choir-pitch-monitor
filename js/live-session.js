// One live session: the microphone's audio going to the analysis worker (and, for a take, to disk)
// while the pitch tracks and ensemble drift are worked out frame by frame.
//
//   microphone blocks --> analysis worker (resample, model windows) --> salience frames
//        |                                                                  |
//        +--> (a take) TakeRecorder --> WAV file          peaks --> PitchTracker --> EnsembleTracker
//
// The session owns the peaks found so far and the pipeline fed with them. Changing the key or the
// smoothness rebuilds the pipeline from the stored peaks (see rebuild), exactly as the file path does.

import { extractFramePeaks } from '../worker/notes.js';
import { EnsemblePipeline, replayPeaks } from '../worker/ensemble-pipeline.js';
import { PeakStore } from './peak-store.js';
import { TakeRecorder } from './take-recorder.js';
import { N_BINS, DEFAULT_THRESHOLD, DEFAULT_REFINE, REFERENCE_A4 } from '../constants.js';

const PEAK_OPTIONS = { threshold: DEFAULT_THRESHOLD, refine: DEFAULT_REFINE, referenceA4: REFERENCE_A4 };

/** Float samples to 24-bit integers (in an Int32Array), clipping what lies outside -1..1. */
export function toInt24(block) {
    const out = new Int32Array(block.length);
    for (let i = 0; i < block.length; i++) {
        const value = block[i];
        out[i] = value >= 1 ? 8388607 : value <= -1 ? -8388608 : Math.round(value < 0 ? value * 8388608 : value * 8388607);
    }
    return out;
}

export class LiveSession {
    #worker;
    #microphone;
    #recorder = null;
    #options;
    #paused = false;
    #ended = false;
    #recordedFrames = 0;
    #finishing = null;            // {resolve, reject} while finish() waits for the worker's LIVE_DONE

    /** Audio lost before it reached the page and filled with silence: how often, and how many frames. */
    gaps = { count: 0, frames: 0 };
    /** Frames of salience received and tracked so far. */
    frames = 0;
    /** Frames that are final but not yet analysed, as the worker last reported. */
    backlog = 0;
    /** The TensorFlow.js backend the worker runs on, once it has loaded the model. */
    backend = null;
    /** @type {PeakStore} */
    store = new PeakStore();
    /** @type {EnsemblePipeline} */
    pipeline;

    /**
     * @param {object} setup
     * @param {Worker} setup.worker the analysis worker
     * @param {import('./microphone.js').Microphone} setup.microphone an open microphone
     * @param {boolean} setup.record also write the audio to disk
     * @param {()=>{key:string, keys:string[], smoothness:number}} setup.options the trackers' settings
     * @param {()=>void} setup.onUpdate called when more frames have been tracked
     * @param {(message:string)=>void} setup.onStatus
     * @param {(message:string, stack?:string)=>void} setup.onError
     */
    constructor({ worker, microphone, record, options, onUpdate, onStatus, onError }) {
        this.#worker = worker;
        this.#microphone = microphone;
        this.record = record;
        this.#options = options;
        this.onUpdate = onUpdate;
        this.onStatus = onStatus;
        this.onError = onError;
        this.pipeline = new EnsemblePipeline(options());
        this.rate = microphone.rate;
        this.channels = microphone.channels;
    }

    get paused() { return this.#paused; }

    async begin() {
        if (this.record) {
            this.#recorder = new TakeRecorder();
            this.#recorder.onError = (message) => this.onError(`Recording failed: ${message}`);
            await this.#recorder.start({ rate: this.rate, channels: this.channels });
        }
        this.#worker.onmessage = (event) => this.#onMessage(event.data);
        this.#worker.postMessage({ type: 'LIVE_START', inputRate: this.rate, channels: this.channels });
        this.#microphone.onBlock = (block, gaps) => this.#onBlock(block, gaps);
    }

    #onBlock(block, gaps) {
        if (this.#paused || this.#ended) { return; }
        for (const gap of gaps ?? []) {
            this.gaps.count++;
            this.gaps.frames += gap.frames;
        }
        this.#recordedFrames += block.length / this.channels;
        // The disk gets a 24-bit copy; the worker gets the float block itself.
        this.#recorder?.write(toInt24(block));
        this.#worker.postMessage({ type: 'LIVE_AUDIO', samples: block.buffer }, [block.buffer]);
    }

    #onMessage(data) {
        switch (data.type) {
            case 'STATUS': this.onStatus(data.message); break;
            case 'READY': this.backend = data.backend; this.onStatus(`analysing on ${data.backend}`); break;
            case 'FRAMES': this.#addFrames(data); break;
            case 'LIVE_DONE': this.#finishing?.resolve(data); break;
            case 'ERROR':
                this.#finishing?.reject(new Error(data.message));
                this.onError(`Analysis failed: ${data.message}`, data.stack);
                break;
            default: console.warn('unexpected message from worker', data);
        }
    }

    #addFrames({ start, count, salience, backlog }) {
        const frequencies = [];
        const saliences = [];
        for (let f = 0; f < count; f++) {
            frequencies.length = 0;
            saliences.length = 0;
            extractFramePeaks(salience, 1, f * N_BINS, PEAK_OPTIONS, (bin, frequency, value) => {
                frequencies.push(frequency);
                saliences.push(value);
            });
            this.store.addFrame(start + f, frequencies, saliences);
            this.pipeline.pushFrame(start + f, frequencies, saliences);
        }
        this.frames = start + count;
        this.backlog = backlog;
        this.onUpdate();
    }

    /** Everything tracked so far, in the shape trackEnsemble returns. */
    snapshot() { return this.pipeline.snapshot(); }

    /** The key or the smoothness changed: track again from the stored peaks, then carry on. */
    rebuild() {
        this.pipeline = new EnsemblePipeline(this.#options());
        replayPeaks(this.pipeline, this.store.toPeaks(), this.frames);
    }

    /**
     * Stop taking audio; for a take, close the file so that what is recorded can be played.
     * @returns {Promise<{file:File, frames:number, levels:{peak:number, voice:number}}|null>}
     */
    async pause() {
        this.#paused = true;
        return this.#recorder ? this.#recorder.pause() : null;
    }

    async resume() {
        await this.#recorder?.resume();
        this.#paused = false;
    }

    /**
     * End the session: analyse the tail and, for a take, finish the file.
     * @returns {Promise<{frames:number, file:File|null, recordedFrames:number, levels:object|null}>}
     */
    async finish() {
        this.#ended = true;
        this.#microphone.onBlock = null;
        const done = new Promise((resolve, reject) => { this.#finishing = { resolve, reject }; });
        this.#worker.postMessage({ type: 'LIVE_STOP' });
        const result = await done;
        let file = null;
        let recordedFrames = 0;
        let levels = null;
        if (this.#recorder) {
            ({ file, frames: recordedFrames, levels } = await this.#recorder.finish());
        }
        this.frames = result.frames;
        return { frames: result.frames, file, recordedFrames, levels };
    }

    /** Drop the session without finishing: nothing more is analysed and a take is deleted. */
    abort() {
        this.#ended = true;
        this.#microphone.onBlock = null;
        this.#worker.postMessage({ type: 'LIVE_ABORT' });
        this.#recorder?.discard();
        this.#recorder = null;
    }
}
