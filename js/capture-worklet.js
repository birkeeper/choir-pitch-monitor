// AudioWorklet processor for Safari, whose MediaStreamTrackProcessor takes video only: posts the
// microphone's audio in chunks straight to the capture worker (capture-worker.js), which turns them into
// blocks exactly as it does the chunks of the track.
//
// The page sends the worker's end of a MessageChannel as {port}. A chunk is {planes, frames, frame}:
// one Float32Array per channel, transferred, and the number of the chunk's first frame since the start,
// which the worker uses as its time. The output stays silent.

class CaptureProcessor extends AudioWorkletProcessor {
    constructor(options) {
        super();
        const { channels, chunkFrames } = options.processorOptions;
        this.channels = channels;
        this.chunkFrames = chunkFrames;
        this.target = null;
        this.frame = 0;
        this.filled = 0;
        this.planes = this.fresh();
        this.port.onmessage = (event) => { this.target = event.data.port; };
    }

    fresh() {
        return Array.from({ length: this.channels }, () => new Float32Array(this.chunkFrames));
    }

    process(inputs) {
        const input = inputs[0];
        const frames = input?.[0]?.length ?? 128;
        // chunkFrames is a multiple of the 128-frame quantum, so a quantum never straddles two chunks.
        for (let channel = 0; channel < this.channels; channel++) {
            // A disconnected input is silence (the new chunk is zero), which keeps the timeline unbroken.
            const samples = input?.[channel];
            if (samples) { this.planes[channel].set(samples, this.filled); }
        }
        this.filled += frames;
        if (this.filled >= this.chunkFrames) {
            if (this.target) {
                this.target.postMessage(
                    { planes: this.planes, frames: this.chunkFrames, frame: this.frame },
                    this.planes.map((plane) => plane.buffer));
            }
            this.frame += this.chunkFrames;
            this.planes = this.fresh();
            this.filled = 0;
        }
        return true;
    }
}

registerProcessor('capture', CaptureProcessor);
