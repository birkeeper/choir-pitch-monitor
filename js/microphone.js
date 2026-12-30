// Opening a microphone, reading its level and capturing its audio.
//
// A worker (capture-worker.js) turns the audio into interleaved blocks for `onBlock`, and the level
// for the meter. It is fed in one of two ways (`source`):
//
// - 'track' (Chrome, Edge): a MediaStreamTrackProcessor, made on the page, whose readable stream is
//   sent to the worker. No AudioContext is involved: the hand-off into WebAudio lost whole 10 ms
//   chunks on Windows. The chunks carry their capture time, so audio that is lost anyway is found,
//   filled with silence and reported with the block. The rate is the device's own.
// - 'worklet' (Safari): Safari has the processor in a worker only, and for video only. A clone of
//   the track is offered to it first, in case a later Safari takes audio; when it is refused, an
//   AudioWorklet (capture-worklet.js) posts the audio straight to the same worker through a
//   MessagePort. The rate is the context's. Lost audio cannot be found this way.
//
// Firefox has no processor at all and is not supported: open() refuses before asking for the
// microphone.

import { LIVE_CAPTURE_BLOCK_FRAMES } from '../constants.js';

const CAPTURE_WORKER_URL = new URL('../worker/capture-worker.js', import.meta.url);
const WORKLET_URL = new URL('./capture-worklet.js', import.meta.url).href;
// A larger buffer in the context gives the audio thread room to absorb a stall without dropping input.
// Nothing is played, so the added latency costs nothing but a slightly later live display.
const LATENCY_HINT = 'playback';
// Frames in a chunk of the worklet: 4 render quanta, about 10 ms, like a chunk of the track.
const WORKLET_CHUNK_FRAMES = 512;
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
    #context = null;
    #worker = null;
    #peaks = [];
    #lost = false;

    /** 'track' or 'worklet', once open: how the audio reaches the worker. */
    source = '';
    /** Why the track could not be used, when the source is 'worklet'. */
    trackRefused = '';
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
    /** Called when the device or the audio session goes away (unplugged, interrupted). */
    onLost = null;

    /**
     * Open a microphone. Must be called from a user gesture: on Safari the context is created before
     * the first await, which iOS requires. Throws a 'CaptureUnsupportedError' in a browser that cannot
     * read it (Firefox), before the user is asked for access.
     *
     * @param {string} [deviceId] empty for the system default
     * @param {{optional?: boolean}} [options] optional: take the default if the device is not there
     */
    async open(deviceId = '', { optional = false } = {}) {
        const onPage = typeof window.MediaStreamTrackProcessor === 'function';
        // Only the worklet needs it, but it cannot wait until that is known.
        const context = onPage ? null : new window.AudioContext({ latencyHint: LATENCY_HINT });
        context?.resume().catch(() => {});
        const worker = new Worker(CAPTURE_WORKER_URL, { type: 'module' });
        try {
            await this.#start(worker, deviceId, optional, onPage, context);
        } catch (error) {
            worker.postMessage({ type: 'STOP' });
            worker.terminate();
            this.#stream?.getTracks().forEach((track) => track.stop());
            this.#stream = null;
            context?.close().catch(() => {});
            this.#context = null;
            throw error;
        }
        if (this.source !== 'worklet') { context?.close().catch(() => {}); }
        this.#listen(worker);
    }

    async #start(worker, deviceId, optional, onPage, context) {
        if (!onPage) {
            worker.postMessage({ type: 'PROBE' });
            const answer = await reply(worker, START_TIMEOUT_MS, { type: 'TIMEOUT' });
            if (answer.type === 'TIMEOUT') { throw unsupported('the capture worker did not answer'); }
            if (answer.type === 'ERROR') { throw unsupported(`the capture worker failed to load: ${answer.message}`); }
            if (!answer.processor) { throw unsupported('no MediaStreamTrackProcessor on the page or in a worker'); }
        }

        const capture = (id) => navigator.mediaDevices.getUserMedia({
            audio: {
                ...(id ? { deviceId: { exact: id } } : {}),
                channelCount: { ideal: 2 },
                // Speech-call processing would distort sustained sung pitch and levels.
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                voiceIsolation: false,
            },
        });
        try {
            this.#stream = await capture(deviceId);
        } catch (error) {
            const missing = error.name === 'OverconstrainedError' || error.name === 'NotFoundError';
            if (!(optional && deviceId && missing)) { throw error; }
            this.#stream = await capture('');
        }
        const track = this.#stream.getAudioTracks()[0];
        const settings = track.getSettings();
        this.channels = settings.channelCount >= 2 ? 2 : 1;
        this.deviceRate = settings.sampleRate ?? null;

        const start = { type: 'START', channels: this.channels, blockFrames: LIVE_CAPTURE_BLOCK_FRAMES };
        const noAudio = { type: 'ERROR', message: 'no audio arrived from the microphone' };
        let ready;
        if (onPage) {
            const processor = new window.MediaStreamTrackProcessor({ track, maxBufferSize: MAX_BUFFER_CHUNKS });
            worker.postMessage({ ...start, readable: processor.readable }, [processor.readable]);
            ready = await reply(worker, START_TIMEOUT_MS, noAudio);
            this.source = 'track';
        } else {
            // The clone is the worker's to stop.
            const clone = track.clone();
            try {
                worker.postMessage({ ...start, track: clone, maxBufferSize: MAX_BUFFER_CHUNKS }, [clone]);
                ready = await reply(worker, START_TIMEOUT_MS, noAudio);
                this.source = 'track';
            } catch (error) {
                clone.stop();
                ready = { type: 'UNSUPPORTED', reason: `a track cannot be sent to a worker: ${error.message}` };
            }
            if (ready.type === 'UNSUPPORTED') {
                this.trackRefused = ready.reason;
                this.source = 'worklet';
                await this.#startWorklet(worker, start, context);
                ready = await reply(worker, START_TIMEOUT_MS, noAudio);
            }
        }

        if (ready.type === 'UNSUPPORTED') { throw unsupported(ready.reason); }
        if (ready.type !== 'READY') { throw new Error(ready.message || 'the microphone could not be read'); }
        this.rate = ready.rate;
        track.addEventListener('ended', () => this.#reportLost('the microphone was disconnected'));
    }

    /** Feed the worker from an AudioWorklet on `context`, through a MessagePort of their own. */
    async #startWorklet(worker, start, context) {
        this.#context = context;
        await context.audioWorklet.addModule(WORKLET_URL);
        const source = context.createMediaStreamSource(this.#stream);
        const node = new AudioWorkletNode(context, 'capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: this.channels,
            channelCountMode: 'explicit',
            channelInterpretation: 'discrete',
            processorOptions: { channels: this.channels, chunkFrames: WORKLET_CHUNK_FRAMES },
        });
        const channel = new MessageChannel();
        node.port.postMessage({ port: channel.port1 }, [channel.port1]);
        worker.postMessage({ ...start, port: channel.port2, rate: context.sampleRate }, [channel.port2]);
        // Nothing is played: the gain of zero only keeps the graph running in browsers that do not
        // process unconnected nodes.
        const silence = context.createGain();
        silence.gain.value = 0;
        source.connect(node);
        node.connect(silence);
        silence.connect(context.destination);
        // Safari puts the context in 'interrupted' for a phone call or Siri.
        context.addEventListener('statechange', () => {
            if (context.state === 'interrupted') { this.#reportLost('the audio session was interrupted'); }
        });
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
        this.#context?.close().catch(() => {});
        this.#context = null;
    }
}
