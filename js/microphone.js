// Opening a microphone and reading its level.
//
// The level comes from one AnalyserNode per channel. Nothing is recorded or played here: the graph
// ends in a gain of zero only to keep it running in browsers that do not process unconnected nodes.

const FFT_SIZE = 1024;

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

    /** Number of channels the device delivers (1 or 2), once open. */
    channels = 0;
    /** The context's sample rate, once open. */
    contextRate = 0;
    /** The rate the browser reports for the device, or null if it does not. */
    deviceRate = null;
    /** Called when the device or the audio session goes away (unplugged, interrupted). */
    onLost = null;

    /**
     * Open a microphone. Must be called from a user gesture: the context is created before the
     * first await, which iOS requires.
     *
     * @param {string} [deviceId] empty for the system default
     */
    async open(deviceId = '') {
        const context = new window.AudioContext();
        this.#context = context;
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
            this.close();
            throw error;
        }

        const track = this.#stream.getAudioTracks()[0];
        const settings = track.getSettings();
        this.channels = settings.channelCount >= 2 ? 2 : 1;
        this.contextRate = context.sampleRate;
        this.deviceRate = settings.sampleRate ?? null;

        const source = context.createMediaStreamSource(this.#stream);
        const splitter = context.createChannelSplitter(this.channels);
        const silence = context.createGain();
        silence.gain.value = 0;
        source.connect(splitter);
        for (let channel = 0; channel < this.channels; channel++) {
            const analyser = context.createAnalyser();
            analyser.fftSize = FFT_SIZE;
            splitter.connect(analyser, channel);
            analyser.connect(silence);
            this.#analysers.push(analyser);
        }
        silence.connect(context.destination);

        track.addEventListener('ended', () => this.onLost?.('the microphone was disconnected'));
        // Safari puts the context in 'interrupted' for a phone call or Siri.
        context.addEventListener('statechange', () => {
            if (context.state === 'interrupted') { this.onLost?.('the audio session was interrupted'); }
        });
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
        this.#stream?.getTracks().forEach((track) => track.stop());
        this.#stream = null;
        this.#analysers = [];
        this.#context?.close().catch(() => {});
        this.#context = null;
    }
}
