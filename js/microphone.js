// Opening a microphone, reading its level and capturing its audio.
//
// The track is read with a MediaStreamTrackProcessor in a worker (capture-worker.js), which posts
// interleaved blocks to `onBlock` and the level for the meter. No AudioContext is involved: the
// hand-off into WebAudio lost whole 10 ms chunks on Windows. The chunks carry their capture time, so
// audio that is lost anyway is found, filled with silence and reported with the block.
//
// Chrome and Edge only have the processor on the page, so its readable stream is sent to the worker.
// Safari only has it in a worker, so a clone of the track is sent and the processor is made there.
// Firefox has neither and is not supported: open() refuses before asking for the microphone.
//
// `rate` is the rate the audio arrives at, which is the device's own: nothing is resampled.

import { LIVE_CAPTURE_BLOCK_FRAMES } from '../constants.js';

const CAPTURE_WORKER_URL = new URL('../worker/capture-worker.js', import.meta.url);
// Chunks the processor may hold while the reader is busy (10 ms each in Chrome): 5 s of slack.
const MAX_BUFFER_CHUNKS = 500;
// How long the microphone has to deliver its first audio.
const START_TIMEOUT_MS = 3000;

/** An error for a browser that cannot take in the microphone this way (name 'CaptureUnsupportedError'). */
function unsupported(detail) {
    const error = new Error(`this browser cannot read the microphone (${detail})`);
    error.name = 'CaptureUnsupportedError';
    return error;
}

/** The answer of the worker to one message of the given type, or `fallback` after `ms`. */
function reply(worker, ms, fallback) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        worker.onmessage = (event) => {
            if (event.data.type === 'PEAKS' || event.data.type === 'BLOCK') { return; }
            clearTimeout(timer);
            resolve(event.data);
        };
        worker.onerror = (event) => {
            clearTimeout(timer);
            resolve({ type: 'ERROR', message: event.message || 'the capture worker failed' });
        };
    });
}

/** The audio input and output devices, with names once the user has granted microphone access. */
export async function listDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) { return { inputs: [], outputs: [] }; }
    const devices = await navigator.mediaDevices.enumerateDevices();
    // 'default' and 'communications' are Chrome's aliases of another entry on the list.
    const real = (device) => device.deviceId !== 'default' && device.deviceId !== 'communications';
    return {
        inputs: devices.filter((device) => device.kind === 'audioinput' && real(device)),
        outputs: devices.filter((device) => device.kind === 'audiooutput' && real(device)),
    };
}

export class Microphone {
    #stream = null;
    #worker = null;
    #peaks = [];
    #lost = false;

    /** Number of channels the device delivers (1 or 2), once open. */
    channels = 0;
    /** The rate of the audio blocks, once open: the rate the audio arrives at. */
    rate = 0;
    /** The rate the browser reports for the device, or null if it does not. */
    deviceRate = null;
    /**
     * Called with each block: a Float32Array of interleaved samples, owned by the receiver, and the gaps
     * filled with silence in it ({offset, frames}, usually none).
     */
    onBlock = null;
    /** Called when the device goes away (unplugged) or can no longer be read. */
    onLost = null;

    /**
     * Open a microphone. Throws a 'CaptureUnsupportedError' in a browser that cannot read it this way
     * (Firefox), before the user is asked for access.
     *
     * @param {string} [deviceId] empty for the system default
     */
    async open(deviceId = '') {
        const worker = new Worker(CAPTURE_WORKER_URL, { type: 'module' });
        try {
            await this.#start(worker, deviceId);
        } catch (error) {
            worker.postMessage({ type: 'STOP' });
            worker.terminate();
            this.#stream?.getTracks().forEach((track) => track.stop());
            this.#stream = null;
            throw error;
        }
        this.#listen(worker);
    }

    async #start(worker, deviceId) {
        const onPage = typeof window.MediaStreamTrackProcessor === 'function';
        if (!onPage) {
            worker.postMessage({ type: 'PROBE' });
            const answer = await reply(worker, START_TIMEOUT_MS, { type: 'TIMEOUT' });
            if (answer.type === 'TIMEOUT') { throw unsupported('the capture worker did not answer'); }
            if (answer.type === 'ERROR') { throw unsupported(`the capture worker failed to load: ${answer.message}`); }
            if (!answer.processor) { throw unsupported('no MediaStreamTrackProcessor on the page or in a worker'); }
        }

        this.#stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
                channelCount: { ideal: 2 },
                // Speech-call processing would distort sustained sung pitch and levels.
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                voiceIsolation: false,
            },
        });
        const track = this.#stream.getAudioTracks()[0];
        const settings = track.getSettings();
        this.channels = settings.channelCount >= 2 ? 2 : 1;
        this.deviceRate = settings.sampleRate ?? null;

        const start = { type: 'START', channels: this.channels, blockFrames: LIVE_CAPTURE_BLOCK_FRAMES };
        if (onPage) {
            const processor = new window.MediaStreamTrackProcessor({ track, maxBufferSize: MAX_BUFFER_CHUNKS });
            worker.postMessage({ ...start, readable: processor.readable }, [processor.readable]);
        } else {
            // The clone is the worker's to stop.
            const clone = track.clone();
            try {
                worker.postMessage({ ...start, track: clone, maxBufferSize: MAX_BUFFER_CHUNKS }, [clone]);
            } catch (error) {
                clone.stop();
                throw unsupported(`a track cannot be sent to a worker: ${error.message}`);
            }
        }

        const ready = await reply(worker, START_TIMEOUT_MS, { type: 'ERROR', message: 'no audio arrived from the microphone' });
        if (ready.type === 'UNSUPPORTED') { throw unsupported(ready.reason); }
        if (ready.type !== 'READY') { throw new Error(ready.message || 'the microphone could not be read'); }
        this.rate = ready.rate;
        track.addEventListener('ended', () => this.#reportLost('the microphone was disconnected'));
    }

    #listen(worker) {
        this.#worker = worker;
        worker.onmessage = (event) => {
            const data = event.data;
            switch (data.type) {
                case 'BLOCK': this.onBlock?.(data.samples, data.gaps); break;
                case 'PEAKS':
                    // The highest since the meter last looked.
                    this.#peaks = this.#peaks.length
                        ? this.#peaks.map((peak, channel) => Math.max(peak, data.peaks[channel]))
                        : data.peaks;
                    break;
                case 'ENDED': this.#reportLost('the microphone was disconnected'); break;
                case 'ERROR': this.#reportLost(`the audio could not be read (${data.message})`); break;
                default: break;
            }
        };
        worker.onerror = (event) => this.#reportLost(event.message || 'the capture worker failed');
    }

    /** The track's end can be reported by the track and by the worker; tell the page once. */
    #reportLost(reason) {
        if (this.#lost) { return; }
        this.#lost = true;
        this.onLost?.(reason);
    }

    /** Peak sample magnitude (0 to 1) of each channel since the last call. */
    readPeaks() {
        const peaks = this.#peaks.length ? this.#peaks : new Array(this.channels).fill(0);
        this.#peaks = [];
        return peaks;
    }

    close() {
        this.onBlock = null;
        if (this.#worker) {
            this.#worker.onmessage = null;
            this.#worker.onerror = null;
            this.#worker.postMessage({ type: 'STOP' });
            // Give it a moment to stop its clone of the track (Safari), then end it.
            const worker = this.#worker;
            setTimeout(() => worker.terminate(), 200);
            this.#worker = null;
        }
        this.#peaks = [];
        this.#stream?.getTracks().forEach((track) => track.stop());
        this.#stream = null;
    }
}
