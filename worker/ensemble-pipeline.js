// From a recording's detections to the ensemble's drift, spread and key, as a live run would produce it.
//
// Detections go frame by frame into the pitch tracker (SORT). What it finds to belong to a confirmed
// track, and not to be within the mask of the track's start, is what the ensemble tracker gets; all
// else is left out. Every frame is fed, silent ones included, and nothing is looked up from later
// frames, so the numbers at any moment only depend on the audio before it -- apart from the
// revisions the ensemble tracker makes when later notes change its path (key or drift), which
// replace fits up to KEY_FIT_HORIZON_SECONDS old (live, those are shown first as measured and then
// corrected; here only the corrected values are kept). That makes a full re-run cheap enough to repeat whenever the keys or the smoothness change.
//
// EnsemblePipeline is the same thing one frame at a time, for a take that is still being recorded;
// trackEnsemble and replayPeaks feed it from detections that are already known.

import { EnsembleTracker, usableIndices } from './ensemble.js';
import { PitchTracker } from './pitch-tracker.js';

/**
 * The pitch tracker and the ensemble tracker, fed one frame at a time.
 */
export class EnsemblePipeline {
    #pitchTracker;
    #ensemble;
    #fits = [];
    #all = [];

    /** Frames fed so far. */
    frames = 0;

    /**
     * @param {object} options
     * @param {string} options.key the starting key, one of KEY_SIGNATURES
     * @param {string[]} [options.keys=[]] the other keys the song changes to
     * @param {number} [options.smoothness] s, the ensemble tracker's short window
     * @param {object} [options.tracking] overrides for PitchTracker's options
     */
    constructor({ key, keys = [], smoothness, tracking }) {
        this.#pitchTracker = new PitchTracker(tracking);
        this.#ensemble = new EnsembleTracker({ key, keys, smoothness });
    }

    /**
     * Feed the detections of the next frame, silent frames included.
     * @param {number} frame has to increase by one with every call
     * @param {ArrayLike<number>} frequencies Hz
     * @param {ArrayLike<number>} saliences
     */
    pushFrame(frame, frequencies, saliences) {
        const usable = usableIndices(frequencies, saliences);
        const released = this.#pitchTracker.push(frame,
            usable.map((k) => frequencies[k]), usable.map((k) => saliences[k]));
        const used = released.filter((sample) => !sample.masked);
        // A revised fit replaces the one with the same index.
        for (const fit of this.#ensemble.push(frame, used.map((sample) => sample.frequency),
            used.map((sample) => sample.frame), used.map((sample) => sample.track))) {
            this.#fits[fit.index] = fit;
        }
        for (const sample of released) { this.#insert(sample); }
        this.frames = frame + 1;
    }

    /**
     * Keep the samples ordered by frame and then by frequency, equal ones in the order they came.
     * Samples are released a few frames late, so they only go back a few places from the end.
     */
    #insert(sample) {
        const all = this.#all;
        let at = all.length;
        while (at > 0 && (all[at - 1].frame > sample.frame
            || (all[at - 1].frame === sample.frame && all[at - 1].frequency > sample.frequency))) {
            at--;
        }
        if (at === all.length) { all.push(sample); } else { all.splice(at, 0, sample); }
    }

    /**
     * Everything found so far, in the shape trackEnsemble returns. It does not disturb the pipeline,
     * which can be fed on afterwards.
     */
    snapshot() {
        const fits = this.#fits;
        const all = this.#all;
        return {
            time: fits.map((fit) => fit.time),
            keyDrift: fits.map((fit) => fit.keyDrift),
            spread: fits.map((fit) => fit.spread),
            keyName: fits.map((fit) => fit.keyName),
            samples: {
                count: all.length,
                frame: Int32Array.from(all, (sample) => sample.frame),
                frequency: Float64Array.from(all, (sample) => sample.frequency),
                masked: Uint8Array.from(all, (sample) => (sample.masked ? 1 : 0)),
                track: Int32Array.from(all, (sample) => sample.track),
            },
        };
    }
}

/**
 * Feed a pipeline the detections of frames 0 to frames - 1.
 * @param {EnsemblePipeline} pipeline
 * @param {{frame:Int32Array, frequency:Float64Array, salience:Float32Array, count:number}} peaks
 *   detections ordered by frame, from extractPeaks or a PeakStore
 * @param {number} frames
 */
export function replayPeaks(pipeline, peaks, frames) {
    let i = 0;
    for (let frame = 0; frame < frames; frame++) {
        const first = i;
        while (i < peaks.count && peaks.frame[i] === frame) { i++; }
        pipeline.pushFrame(frame, peaks.frequency.subarray(first, i), peaks.salience.subarray(first, i));
    }
}

/**
 * @param {{frame:Int32Array, frequency:Float64Array, salience:Float32Array, count:number}} peaks
 *   detections ordered by frame, from extractPeaks
 * @param {number} frames number of frames in the recording
 * @param {object} options as for EnsemblePipeline
 * @returns {{time:number[], keyDrift:number[], spread:number[], keyName:string[],
 *            samples:{count:number, frame:Int32Array, frequency:Float64Array, masked:Uint8Array,
 *                     track:Int32Array}}}
 *   one entry per fit (see EnsembleTracker.push), and the samples that belong to tracks, masked
 *   ones included, ordered by frame and then by frequency
 */
export function trackEnsemble(peaks, frames, options) {
    const pipeline = new EnsemblePipeline(options);
    replayPeaks(pipeline, peaks, frames);
    return pipeline.snapshot();
}
