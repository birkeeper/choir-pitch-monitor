// The detections of a take, growing as frames arrive: parallel arrays of frame, frequency and
// salience, in the shape trackEnsemble takes (see extractPeaks).

export class PeakStore {
    #frame = new Int32Array(4096);
    #frequency = new Float64Array(4096);
    #salience = new Float32Array(4096);
    #count = 0;

    get count() { return this.#count; }

    /** Add the detections of one frame. Frames must not go backwards. */
    addFrame(frame, frequencies, saliences) {
        const extra = frequencies.length;
        if (this.#count + extra > this.#frame.length) { this.#grow(this.#count + extra); }
        for (let i = 0; i < extra; i++) {
            this.#frame[this.#count] = frame;
            this.#frequency[this.#count] = frequencies[i];
            this.#salience[this.#count] = saliences[i];
            this.#count++;
        }
    }

    #grow(needed) {
        let size = this.#frame.length;
        while (size < needed) { size *= 2; }
        const frame = new Int32Array(size);
        const frequency = new Float64Array(size);
        const salience = new Float32Array(size);
        frame.set(this.#frame.subarray(0, this.#count));
        frequency.set(this.#frequency.subarray(0, this.#count));
        salience.set(this.#salience.subarray(0, this.#count));
        this.#frame = frame;
        this.#frequency = frequency;
        this.#salience = salience;
    }

    /** Views of what is stored so far; valid until the next addFrame. */
    toPeaks() {
        return {
            frame: this.#frame.subarray(0, this.#count),
            frequency: this.#frequency.subarray(0, this.#count),
            salience: this.#salience.subarray(0, this.#count),
            count: this.#count,
        };
    }
}
