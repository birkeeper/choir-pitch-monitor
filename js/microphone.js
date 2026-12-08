// Opening a microphone, reading its level and capturing its audio.
//
// The level comes from one AnalyserNode per channel. The audio comes from an AudioWorklet
// (capture-worklet.js) that posts interleaved blocks to `onBlock`. Nothing is played: the graph ends
// in a gain of zero only to keep it running in browsers that do not process unconnected nodes.
//
// The context is made to run at the rate the device reports, where the browser allows it, so that
// the audio is not resampled before it gets here; `rate` is the rate of the blocks either way.

import { LIVE_CAPTURE_BLOCK_FRAMES } from '../constants.js';

const FFT_SIZE = 1024;
// A larger buffer in the context gives the audio thread room to absorb a stall without dropping input.
// Nothing is played, so the added latency costs nothing but a slightly later live display.
const LATENCY_HINT = 'playback';
const WORKLET_URL = new URL('./capture-worklet.js', import.meta.url).href;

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
    #analysers = [];
    #buffer = new Float32Array(FFT_SIZE);
    #node = null;

    /** Number of channels the device delivers (1 or 2), once open. */
    channels = 0;
    /** The rate of the audio blocks, once open: the context's sample rate. */
    rate = 0;
    /** The rate the browser reports for the device, or null if it does not. */
    deviceRate = null;
    /** Called with each block: a Float32Array of interleaved samples, owned by the receiver. */
    onBlock = null;
    /** Called when the device or the audio session goes away (unplugged, interrupted). */
    onLost = null;

    /**
     * Open a microphone. Must be called from a user gesture: the context is created before the
     * first await, which iOS requires.
     *
     * @param {string} [deviceId] empty for the system default
     */
    async open(deviceId = '') {
        let context = new window.AudioContext({ latencyHint: LATENCY_HINT });
        context.resume().catch(() => {});

        try {
            this.#stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
                    channelCount: { ideal: 2 },
                    // Speech-call processing would distort sustained sung pitch and levels.
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false,
                },
            });
        } catch (error) {
            context.close().catch(() => {});
            throw error;
        }

        const track = this.#stream.getAudioTracks()[0];
        const settings = track.getSettings();
        this.channels = settings.channelCount >= 2 ? 2 : 1;
        this.deviceRate = settings.sampleRate ?? null;

        this.#context = context;
        try {
            // The context was made before the device was known, at the output's rate. If the device
            // runs at another rate, try a context at that rate; browsers that refuse (or leave it
            // suspended without a gesture) keep the first one, and resample for us.
            if (this.deviceRate && this.deviceRate !== context.sampleRate) {
                const matched = await this.#tryContext(this.deviceRate);
                if (matched) {
                    context.close().catch(() => {});
                    context = matched;
                    this.#context = matched;
                }
            }
            await this.#connect(context);
        } catch (error) {
            this.close();
            throw error;
        }
        this.rate = context.sampleRate;

        track.addEventListener('ended', () => this.onLost?.('the microphone was disconnected'));
        // Safari puts the context in 'interrupted' for a phone call or Siri.
        context.addEventListener('statechange', () => {
            if (context.state === 'interrupted') { this.onLost?.('the audio session was interrupted'); }
        });
    }

    /** A running context at `rate` that accepts this stream, or null. */
    async #tryContext(rate) {
        let candidate = null;
        try {
            candidate = new window.AudioContext({ sampleRate: rate, latencyHint: LATENCY_HINT });
            const running = await Promise.race([
                candidate.resume().then(() => candidate.state === 'running'),
                new Promise((resolve) => setTimeout(() => resolve(false), 500)),
            ]);
            if (!running) { throw new Error('not running'); }
            // Firefox refuses a stream whose rate differs from the context's.
            candidate.createMediaStreamSource(this.#stream).disconnect();
            return candidate;
        } catch {
            candidate?.close().catch(() => {});
            return null;
        }
    }

    async #connect(context) {
        await context.audioWorklet.addModule(WORKLET_URL);
        const channels = this.channels;
        const source = context.createMediaStreamSource(this.#stream);
        const splitter = context.createChannelSplitter(channels);
        const silence = context.createGain();
        silence.gain.value = 0;
        source.connect(splitter);
        for (let channel = 0; channel < channels; channel++) {
            const analyser = context.createAnalyser();
            analyser.fftSize = FFT_SIZE;
            splitter.connect(analyser, channel);
            analyser.connect(silence);
            this.#analysers.push(analyser);
        }

        this.#node = new AudioWorkletNode(context, 'capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: channels,
            channelCountMode: 'explicit',
            channelInterpretation: 'discrete',
            processorOptions: { channels, blockFrames: LIVE_CAPTURE_BLOCK_FRAMES },
        });
        this.#node.port.onmessage = (event) => this.onBlock?.(event.data);
        source.connect(this.#node);
        this.#node.connect(silence);
        silence.connect(context.destination);
    }

    /** Peak sample magnitude (0 to 1) of each channel over the latest block. */
    readPeaks() {
        return this.#analysers.map((analyser) => {
            analyser.getFloatTimeDomainData(this.#buffer);
            let peak = 0;
            for (let i = 0; i < this.#buffer.length; i++) {
                const value = Math.abs(this.#buffer[i]);
                if (value > peak) { peak = value; }
            }
            return peak;
        });
    }

    close() {
        this.onBlock = null;
        if (this.#node) { this.#node.port.onmessage = null; }
        this.#node = null;
        this.#stream?.getTracks().forEach((track) => track.stop());
        this.#stream = null;
        this.#analysers = [];
        this.#context?.close().catch(() => {});
        this.#context = null;
    }
}
