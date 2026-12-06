// AudioWorklet processor: hands the microphone's audio to the main thread in blocks.
//
// The blocks are interleaved Float32 (frame 0 channel 0, frame 0 channel 1, frame 1 channel 0, ...) of
// `blockFrames` frames each. The audio thread does nothing else, and the buffer is transferred, not
// copied. The output stays silent.

class CaptureProcessor extends AudioWorkletProcessor {
    constructor(options) {
        super();
        const { channels, blockFrames } = options.processorOptions;
        this.channels = channels;
        this.blockFrames = blockFrames;
        this.buffer = new Float32Array(channels * blockFrames);
        this.filled = 0;
    }

    process(inputs) {
        const input = inputs[0];
        const frames = input?.[0]?.length ?? 128;
        for (let i = 0; i < frames; i++) {
            for (let channel = 0; channel < this.channels; channel++) {
                // A disconnected input is silence, which keeps the timeline unbroken.
                this.buffer[this.filled++] = input?.[channel]?.[i] ?? 0;
            }
            if (this.filled === this.buffer.length) {
                this.port.postMessage(this.buffer, [this.buffer.buffer]);
                this.buffer = new Float32Array(this.channels * this.blockFrames);
                this.filled = 0;
            }
        }
        return true;
    }
}

registerProcessor('capture', CaptureProcessor);
