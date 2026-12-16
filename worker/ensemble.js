// Ensemble drift and spread, tracked causally so the same code can run on live audio.
//
// Grown from the "key fit" and "spread" sections of scripts/script_analyse_ensemble_drift.m.
// EnsembleTracker is fed one frame at a time and only ever looks back. Each fit is first given as it
// was measured, at the newest hop, and may then be revised for up to KEY_FIT_HORIZON_SECONDS as
// later notes show which path the choir took; older fits are final. A recording therefore gives
// the numbers a live run ends up with.
//
// Key fit: notes are folded onto one octave (cents above C) and compared with a template of the
// starting key's scale, shifted. A shift of that template is the drift plus 100 cents for every
// semitone the music has modulated: the template of a key t semitones higher is the starting key's
// template shifted by 100 t. The catch is that key and whole-semitone drift cannot be told apart
// by the notes: a key at drift d predicts exactly the notes of the key a semitone higher at
// d - 100 (twins). Only the continuity of the drift over time tells a modulation from a slip.
//
// Viterbi (Research/drift-lockin-analysis-2026-12-15.md, option 5). The states are every selected
// key at every drift from KEY_FIT_DRIFT_MIN to KEY_FIT_DRIFT_MAX in steps of KEY_FIT_DRIFT_STEP.
// Every hop of KEY_FIT_HOP_FRAMES frames:
//  - Evidence: each note sounding in the hop casts one vote (its samples share it), scored by the
//    template at the note's pitch minus the state's shift. Notes that carry no key information
//    (jazzy passages, talking) score about alike for every state, so they change nothing.
//  - Transition: the best path into every state, from every state of the hop before, paying for
//    the drift move (Gaussian walk with a floor, see constants.js) and for a key change.
//  - Read-out: the best state is the live value. Following the best paths back from it gives the
//    path, which can differ from what was read out before: fits up to KEY_FIT_HORIZON_SECONDS old
//    are revised where it changed their key, or moved their drift by KEY_FIT_REVISE_CENTS or more.
//    Twins always score alike, so a twin can only win through its path, which must have paid for a
//    100-cent jump; the tracker keeps the best path into every state, so a doubtful step is undone
//    once later notes decide it.
// A key change on the path is moved to the onset of a note (a note's first unmasked sample), at
// most KEY_FIT_ONSET_SEARCH_SECONDS before its hop, after which the samples fit the new key best.
// From there on each sample is judged in the key in effect at its own frame.
//
// The short window (the user's smoothness) refines the drift: the real peak of its score within
// +/-KEY_FIT_JUMP of the path's drift, weighted by a Gaussian on the distance. The spread is
// measured over it too: each sample, in its key, is compared with the nearest scale note after
// taking out the drift; the spread is the median absolute deviation of those residuals.

import {
    REFERENCE_A4, MAX_FRAME_PITCHES, ENSEMBLE_F_MIN, ENSEMBLE_F_MAX, FRAME_RATE, FRAME_DURATION,
    KEY_FIT_SMOOTHNESS_DEFAULT, KEY_FIT_HOP_FRAMES, KEY_FIT_TEMPLATE_WIDTH,
    KEY_FIT_START_RANGE, KEY_FIT_START_STD, KEY_FIT_JUMP, KEY_FIT_MIN_DETECTIONS_PER_FRAME,
    KEY_FIT_DRIFT_MIN, KEY_FIT_DRIFT_MAX, KEY_FIT_DRIFT_STEP, KEY_FIT_DRIFT_SIGMA,
    KEY_FIT_JUMP_COST, KEY_FIT_JUMP_SLOPE, KEY_FIT_KEY_COST, KEY_FIT_EVIDENCE_WEIGHT,
    KEY_FIT_HORIZON_SECONDS, KEY_FIT_REVISE_CENTS, KEY_FIT_ONSET_SEARCH_SECONDS, KEY_FIT_MOVE_STD,
} from '../constants.js';

const OCTAVE = 1200;
const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];

/**
 * Key signatures offered to the user, in menu order: 'none' (every semitone), then sharps down to
 * no accidentals and on through the flats. All fifteen are listed, as they can all appear in sheet
 * music, although some name the same pitch classes: 7# = 5b (C# / Db), 6# = 6b (F# / Gb) and
 * 5# = 7b (B / Cb).
 */
export const KEY_SIGNATURES = [
    'none', '7#', '6#', '5#', '4#', '3#', '2#', '1#', '0',
    '1b', '2b', '3b', '4b', '5b', '6b', '7b',
];

/**
 * Scale notes of a key signature, in cents above C.
 *
 * A key signature names a major key and its relative minor, which share their notes, so one major
 * scale serves both. Each sharp moves the tonic up a fifth (7 semitones), each flat down a fifth.
 *
 * @param {string} key one of KEY_SIGNATURES
 * @returns {number[]}
 */
export function scaleFromKey(key) {
    if (key === 'none') {
        return Array.from({ length: 12 }, (_, i) => 100 * i);
    }
    const match = /^([0-7])([#b]?)$/.exec(key);
    if (!match) { throw new Error(`unknown key signature: ${key}`); }
    const count = Number(match[1]);
    const tonic = mod((match[2] === 'b' ? -7 : 7) * count, 12);
    return MAJOR_STEPS.map((step) => 100 * mod(tonic + step, 12)).sort((a, b) => a - b);
}

/**
 * Semitones above C of the major tonic a key signature names; 0 for 'none'.
 *
 * @param {string} key one of KEY_SIGNATURES
 * @returns {number} 0..11
 */
export function tonicOfKey(key) {
    if (key === 'none') { return 0; }
    scaleFromKey(key);   // validates the key
    return mod((key.endsWith('b') ? -7 : 7) * Number(key[0]), 12);
}

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const LETTER_STEPS = [0, 2, 4, 5, 7, 9, 11];
const SHARP_ORDER = 'FCGDAEB';   // flats are added in the reverse order

/**
 * How a key signature spells its scale notes: semitone above C (0..11) -> letter and alteration
 * (+1 sharp, -1 flat). Spelled as the signature does, so 3b gives Eb, Ab and Bb, and 7# gives E#
 * and B#. With no key every semitone is a scale note, spelled with sharps.
 *
 * @param {string} key one of KEY_SIGNATURES
 * @returns {Map<number, {letter:string, alteration:number}>}
 */
export function scaleSpelling(key) {
    const spelling = new Map();
    if (key === 'none') {
        for (let step = 0; step < 12; step++) {
            const i = LETTER_STEPS.findLastIndex((letterStep) => letterStep <= step);
            spelling.set(step, { letter: LETTERS[i], alteration: step - LETTER_STEPS[i] });
        }
        return spelling;
    }
    scaleFromKey(key);   // validates the key
    const count = Number(key[0]);
    const flats = key.endsWith('b');
    const altered = flats ? [...SHARP_ORDER].reverse().slice(0, count) : [...SHARP_ORDER].slice(0, count);
    LETTERS.forEach((letter, i) => {
        const alteration = altered.includes(letter) ? (flats ? -1 : 1) : 0;
        spelling.set(mod(LETTER_STEPS[i] + alteration, 12), { letter, alteration });
    });
    return spelling;
}

/**
 * Name a detected pitch by its nearest scale note once the key drift is taken out, as the spread
 * does: with a drift of +30 cents, a pitch 30 cents above A4 is "A4 +0".
 *
 * @param {number} frequency Hz
 * @param {number} drift cents, the key fit in effect (0 if there is none)
 * @param {Map<number, {letter:string, alteration:number}>} spelling from scaleSpelling
 * @returns {{name:string, midi:number, cents:number}} name with octave (scientific pitch, by
 *   letter, so Cb4 is the B below middle C sounding), the scale note's MIDI number before drift,
 *   and the deviation from it in cents
 */
export function nearestScaleNote(frequency, drift, spelling) {
    const exact = 69 + 12 * Math.log2(frequency / REFERENCE_A4) - drift / 100;
    let best = null;
    for (const [step, spelled] of spelling) {
        const midi = step + 12 * Math.round((exact - step) / 12);
        if (best === null || Math.abs(exact - midi) < Math.abs(exact - best.midi)) {
            best = { midi, spelled };
        }
    }
    const { letter, alteration } = best.spelled;
    const accidental = alteration > 0 ? '#' : alteration < 0 ? 'b' : '';
    const octave = Math.floor((best.midi - alteration) / 12) - 1;
    return { name: `${letter}${accidental}${octave}`, midi: best.midi, cents: 100 * (exact - best.midi) };
}

/** Floored modulo, like Octave's mod: the result has the sign of the divisor. */
function mod(x, m) {
    return ((x % m) + m) % m;
}

/** Signed distance on the octave circle, in [-600, 600). */
function wrapOctave(cents) {
    return mod(cents + OCTAVE / 2, OCTAVE) - OCTAVE / 2;
}

/** Cents above C, folded to one octave, unrounded. */
function foldedCents(frequency) {
    return mod(OCTAVE * Math.log2(frequency / REFERENCE_A4) + 900, OCTAVE);
}

/**
 * The detections of a frame the ensemble measurement uses: the MAX_FRAME_PITCHES most salient, of
 * those the ones within the f0 range. The script this was ported from reads such a list.
 *
 * @returns {number[]} indices into the two arrays, ascending
 */
export function usableIndices(frequencies, saliences) {
    let order = Array.from({ length: frequencies.length }, (_, i) => i);
    if (order.length > MAX_FRAME_PITCHES) {
        order = order.sort((a, b) => saliences[b] - saliences[a]).slice(0, MAX_FRAME_PITCHES);
    }
    return order
        .filter((i) => frequencies[i] >= ENSEMBLE_F_MIN && frequencies[i] <= ENSEMBLE_F_MAX)
        .sort((a, b) => a - b);
}

/** Median of the first `count` values; sorts them in place. */
function medianInPlace(values, count) {
    const sorted = values.subarray(0, count).sort();
    const middle = count >> 1;
    return count % 2 ? sorted[middle] : 0.5 * (sorted[middle - 1] + sorted[middle]);
}



/** Weight of a refinement whose drift lies `move` cents from the path's drift. */
function moveWeight(move) {
    return Math.exp(-(move ** 2) / (2 * KEY_FIT_MOVE_STD ** 2));
}

const HOP = KEY_FIT_HOP_FRAMES;

export class EnsembleTracker {
    #scale;                 // the starting key's scale notes, in cents above C
    #template;              // its template, zero mean, stored twice over (see the constructor)
    #short;                 // the short window, in frames: the smoothness
    #offsets = [];          // per key index: semitones above the starting key (0..11); index 0 starts
    #names = [];            // per key index: the key signature the user selected

    // Viterbi states: key index k and drift index i, state k * #nd + i, drift KEY_FIT_DRIFT_MIN +
    // i * KEY_FIT_DRIFT_STEP.
    #nd;
    #delta;                 // best path score into each state, the best being 0
    #next;
    #best;                  // per state: the best path into it from the same key, and from where
    #bestFrom;
    #evidence;
    #nearCost;              // drift move cost for moves up to #near steps (below that the Gaussian is cheaper)
    #near;
    #horizon;               // hops a fit can still be revised
    #back = [];             // back-pointers of the last #horizon hops; #back[j] belongs to hop #backFirst + j
    #backFirst = 0;
    #pathKey = [];          // per hop: key index of the path as last traced
    #pathDrift = [];        // per hop: its drift, cents
    #refinedAround = [];    // per hop: the path drift its fit was last refined around
    // Key changes on the path, ordered: from `frame` on, key index `key`; `hop` is the hop where the
    // path changed. The first entry is the starting key.
    #changes = [{ frame: -Infinity, key: 0, hop: -1 }];

    // Samples, ordered by frame, from #head on: frame, folded cents (unrounded) and track. Plain
    // arrays, compacted now and then. #onsets: track -> its first sample's frame.
    #frames = [];
    #cents = [];
    #tracks = [];
    #head = 0;
    #onsets = new Map();
    // Samples not yet in a hop's evidence: folded cents, track, hop. A sample whose hop has passed
    // already (it came late) counts in the next hop.
    #pending = [];

    #firstFrame = null;     // frame of the first sample: the hops start there
    #fitCount = 0;          // hops (fits) made so far; also the index of the next one
    #scratch = new Float64Array(0);

    /**
     * @param {object} [options]
     * @param {string} [options.key='none'] the starting key, one of KEY_SIGNATURES
     * @param {string[]} [options.keys=[]] the other keys the song changes to (ignored with 'none')
     * @param {number} [options.smoothness] s, the short window (also the one the spread is measured
     *   over); rounded to whole frames
     */
    constructor({ key = 'none', keys = [], smoothness = KEY_FIT_SMOOTHNESS_DEFAULT } = {}) {
        this.#short = Math.max(1, Math.round(smoothness * FRAME_RATE));
        this.#scale = scaleFromKey(key);
        const start = tonicOfKey(key);
        for (const other of key === 'none' ? [key] : [key, ...keys]) {
            const offset = mod(tonicOfKey(other) - start, 12);
            if (!this.#offsets.includes(offset)) {
                this.#offsets.push(offset);
                this.#names.push(other);
            }
        }

        // Gaussian bump on every scale note, with zero mean so a flat histogram scores 0 for every
        // shift.
        const template = new Float64Array(OCTAVE);
        for (let x = 0; x < OCTAVE; x++) {
            for (const note of this.#scale) {
                const distance = Math.abs(wrapOctave(x - note));
                template[x] += Math.exp(-(distance ** 2) / (2 * KEY_FIT_TEMPLATE_WIDTH ** 2));
            }
        }
        const mean = template.reduce((sum, value) => sum + value, 0) / OCTAVE;
        // Stored twice over, so the evidence can index it without a modulo per state.
        this.#template = new Float64Array(2 * OCTAVE);
        for (let x = 0; x < 2 * OCTAVE; x++) { this.#template[x] = template[x % OCTAVE] - mean; }

        this.#nd = Math.floor((KEY_FIT_DRIFT_MAX - KEY_FIT_DRIFT_MIN) / KEY_FIT_DRIFT_STEP) + 1;
        const states = this.#nd * this.#offsets.length;
        this.#delta = new Float64Array(states);
        this.#next = new Float64Array(states);
        this.#best = new Float64Array(states);
        this.#bestFrom = new Int32Array(states);
        this.#evidence = new Float64Array(states);
        for (let s = 0; s < states; s++) {
            const drift = this.#driftOf(s);
            this.#delta[s] = s < this.#nd && Math.abs(drift) <= KEY_FIT_START_RANGE
                ? -(drift ** 2) / (2 * KEY_FIT_START_STD ** 2) : -Infinity;
        }
        // Moves up to #near steps cost the cheaper of the Gaussian walk and the jump; beyond, the
        // jump is always cheaper, which the transition handles in linear time.
        const costs = [];
        for (let steps = 0; steps < this.#nd; steps++) {
            const cents = steps * KEY_FIT_DRIFT_STEP;
            const walk = cents ** 2 / (2 * KEY_FIT_DRIFT_SIGMA ** 2);
            const jump = KEY_FIT_JUMP_COST + KEY_FIT_JUMP_SLOPE * cents;
            if (steps > 0 && walk >= jump) { break; }
            costs.push(Math.min(walk, jump));
        }
        this.#nearCost = Float64Array.from(costs);
        this.#near = costs.length - 1;
        this.#horizon = Math.max(1, Math.round(KEY_FIT_HORIZON_SECONDS * FRAME_RATE / HOP));
    }

    /**
     * Feed one frame.
     *
     * Frames must arrive in order. Silent frames may be passed (with no frequencies) or left out;
     * either way the fits stay on their grid of KEY_FIT_HOP_FRAMES, which starts at the first sample.
     *
     * The caller chooses the samples. Each may carry its own frame, earlier than `frame` (a sample
     * that only later turned out to belong to a note): it enters the short windows where it belongs,
     * and the evidence of the next hop not yet made. Samples outside the f0 range are left out.
     *
     * @param {number} frame the frame of this call; has to increase
     * @param {ArrayLike<number>} frequencies Hz
     * @param {ArrayLike<number>} [frames] the frame of each sample (default: `frame`)
     * @param {ArrayLike<number>} [tracks] the note (pitch track) of each sample: one vote per note
     *   per hop, and the onsets a key change can be moved to (default: none; every sample then
     *   counts 1/KEY_FIT_HOP_FRAMES of a vote, and its frame is a possible key change)
     * @returns {{index:number, frame:number, time:number, keyDrift:number, spread:number,
     *            keyName:string}[]} the fits that fell due, usually none or one, preceded by the
     *   earlier fits the path revised; a fit is identified by its index, counting from 0. keyDrift
     *   (cents) is NaN when the short window held too few samples or no real peak; spread is NaN
     *   when it held too few samples. keyName is the key in effect.
     */
    push(frame, frequencies, frames = null, tracks = null) {
        const results = [];
        const usable = [];
        for (let i = 0; i < frequencies.length; i++) {
            if (frequencies[i] >= ENSEMBLE_F_MIN && frequencies[i] <= ENSEMBLE_F_MAX) { usable.push(i); }
        }
        const frameOf = (i) => (frames ? frames[i] : frame);
        if (this.#firstFrame === null) {
            if (usable.length === 0) { return results; }
            this.#firstFrame = Math.min(...usable.map(frameOf));
        }

        // Fits due before this frame see only earlier frames.
        while (this.#fitFrame(this.#fitCount) < frame) {
            results.push(...this.#fitAt(this.#fitCount));
        }
        for (const i of usable) {
            this.#add(frameOf(i), frequencies[i], tracks ? tracks[i] : -1);
        }
        // A fit due at exactly this frame includes it.
        if (this.#fitFrame(this.#fitCount) === frame) {
            results.push(...this.#fitAt(this.#fitCount));
        }
        return results;
    }

    /** The last frame of hop `hop`, where its fit is made. */
    #fitFrame(hop) {
        return this.#firstFrame + (hop + 1) * HOP - 1;
    }

    /** The hop a frame lies in (may be negative before the first sample). */
    #hopOf(frame) {
        return Math.floor((frame - this.#firstFrame) / HOP);
    }

    #driftOf(state) {
        return KEY_FIT_DRIFT_MIN + (state % this.#nd) * KEY_FIT_DRIFT_STEP;
    }

    /** Enter one sample, in frame order. Late arrivals only go back a few frames. */
    #add(frame, frequency, track) {
        const cents = foldedCents(frequency);
        let at = this.#frames.length;
        while (at > this.#head && this.#frames[at - 1] > frame) { at--; }
        this.#frames.splice(at, 0, frame);
        this.#cents.splice(at, 0, cents);
        this.#tracks.splice(at, 0, track);
        this.#pending.push({ cents, track, hop: Math.max(this.#hopOf(frame), this.#fitCount) });
        if (track >= 0) {
            // Kept for good: an onset dropped with its samples would reappear, later, with the
            // note's next sample. One entry per note is little even for hours.
            const onset = this.#onsets.get(track);
            if (onset === undefined || frame < onset) { this.#onsets.set(track, frame); }
        }
    }

    /** Drop what no fit, revision or key-change search can need any more. */
    #expire(hop) {
        const oldest = Math.max(0, hop - this.#horizon);   // the oldest fit that can be revised
        const edge = this.#fitFrame(oldest) - this.#short
            - Math.round((KEY_FIT_ONSET_SEARCH_SECONDS) * FRAME_RATE) - HOP;
        while (this.#head < this.#frames.length && this.#frames[this.#head] <= edge) { this.#head++; }
        if (this.#head > 4096 && this.#head > this.#frames.length / 2) {
            for (const list of [this.#frames, this.#cents, this.#tracks]) { list.splice(0, this.#head); }
            this.#head = 0;
        }
        while (this.#changes.length > 1 && this.#changes[1].frame <= edge) { this.#changes.shift(); }
    }

    /** The key index in effect at a frame. */
    #keyAt(frame) {
        for (let i = this.#changes.length - 1; ; i--) {
            if (this.#changes[i].frame <= frame) { return this.#changes[i].key; }
        }
    }

    /** Indices of the samples in (frame - length, frame]. */
    #window(frame, length) {
        let end = this.#frames.length;
        while (end > this.#head && this.#frames[end - 1] > frame) { end--; }
        let start = end;
        while (start > this.#head && this.#frames[start - 1] > frame - length) { start--; }
        return [start, end];
    }

    /** Make hop `hop`: a Viterbi step, the trace-back, and the fits it made or revised. */
    #fitAt(hop) {
        this.#fitCount++;
        this.#expire(hop);
        this.#collectEvidence(hop);
        this.#step();

        // The live state, and the path back from it as far as fits can be revised.
        let state = 0;
        for (let s = 1; s < this.#delta.length; s++) { if (this.#delta[s] > this.#delta[state]) { state = s; } }
        const oldest = Math.max(0, hop - this.#horizon);
        const path = new Int32Array(hop - oldest + 1);
        path[hop - oldest] = state;
        for (let h = hop; h > oldest; h--) {
            path[h - oldest - 1] = this.#back[h - this.#backFirst][path[h - oldest]];
        }

        // Where it departs from what was read out before.
        let diverge = hop;
        for (let h = oldest; h < hop; h++) {
            const s = path[h - oldest];
            if (this.#pathKey[h] !== Math.floor(s / this.#nd) || this.#pathDrift[h] !== this.#driftOf(s)) {
                diverge = h;
                break;
            }
        }
        for (let h = diverge; h <= hop; h++) {
            this.#pathKey[h] = Math.floor(path[h - oldest] / this.#nd);
            this.#pathDrift[h] = this.#driftOf(path[h - oldest]);
        }

        // Key changes from the divergence on are placed anew. `changed`: the earliest frame where
        // the key in effect is now different.
        const removed = [];
        while (this.#changes.length > 1 && this.#changes[this.#changes.length - 1].hop >= diverge) {
            removed.push(this.#changes.pop());
        }
        const added = [];
        for (let h = Math.max(diverge, 1); h <= hop; h++) {
            if (this.#pathKey[h] === this.#pathKey[h - 1]) { continue; }
            const change = { frame: this.#placeChange(h), key: this.#pathKey[h], hop: h };
            this.#changes.push(change);
            added.push(change);
        }
        let changed = Infinity;
        const same = (a, b) => a.frame === b.frame && a.key === b.key;
        for (const change of removed) { if (!added.some((other) => same(change, other))) { changed = Math.min(changed, change.frame); } }
        for (const change of added) { if (!removed.some((other) => same(change, other))) { changed = Math.min(changed, change.frame); } }

        // The new fit, and the earlier ones whose short window (fitFrame - short, fitFrame] reaches
        // a frame whose key changed, or whose path drift moved KEY_FIT_REVISE_CENTS or more from the
        // drift they were refined around (smaller moves hardly change the refinement).
        const results = [];
        for (let h = oldest; h < hop; h++) {
            if (this.#fitFrame(h) >= changed
                || Math.abs(this.#pathDrift[h] - this.#refinedAround[h]) >= KEY_FIT_REVISE_CENTS) {
                results.push(this.#evaluate(h));
            }
        }
        results.push(this.#evaluate(hop));
        return results;
    }

    /** Fill #evidence with the votes of the samples pending for hops up to `hop`. */
    #collectEvidence(hop) {
        const votes = [];
        const counts = new Map();
        const rest = [];
        for (const sample of this.#pending) {
            if (sample.hop > hop) { rest.push(sample); continue; }
            votes.push(sample);
            if (sample.track >= 0) { counts.set(sample.track, (counts.get(sample.track) ?? 0) + 1); }
        }
        this.#pending = rest;

        const evidence = this.#evidence.fill(0);
        const nd = this.#nd;
        const template = this.#template;
        for (const { cents, track } of votes) {
            // One vote per note per hop, shared by its samples; a sample without a note as if it
            // were one frame of a note.
            const weight = KEY_FIT_EVIDENCE_WEIGHT / (track >= 0 ? counts.get(track) : HOP);
            const bin = mod(Math.round(cents), OCTAVE);
            for (let k = 0; k < this.#offsets.length; k++) {
                // template[(bin - shift) mod OCTAVE] for shift = drift + 100 * offset, from the
                // lowest drift up; the doubled template keeps the index in range.
                const top = mod(bin - KEY_FIT_DRIFT_MIN - 100 * this.#offsets[k], OCTAVE) + OCTAVE;
                const base = k * nd;
                for (let i = 0; i < nd; i++) { evidence[base + i] += weight * template[top - i * KEY_FIT_DRIFT_STEP]; }
            }
        }
    }

    /** One Viterbi step: #delta becomes the best path score into every state, with back-pointers. */
    #step() {
        const nd = this.#nd;
        const keys = this.#offsets.length;
        const delta = this.#delta;
        const best = this.#best;
        const from = this.#bestFrom;
        const slope = KEY_FIT_JUMP_SLOPE * KEY_FIT_DRIFT_STEP;
        const near = this.#near;
        const nearCost = this.#nearCost;

        // Within each key: the best predecessor of every drift. Jumps (cost J + slope per step) in
        // two linear sweeps, nearby moves (where the Gaussian walk is cheaper) directly.
        for (let k = 0; k < keys; k++) {
            const base = k * nd;
            let run = -Infinity;
            let at = -1;
            for (let i = 0; i < nd; i++) {
                run -= slope;
                if (delta[base + i] > run) { run = delta[base + i]; at = i; }
                best[base + i] = run;
                from[base + i] = at;
            }
            run = -Infinity;
            at = -1;
            for (let i = nd - 1; i >= 0; i--) {
                run -= slope;
                if (delta[base + i] > run) { run = delta[base + i]; at = i; }
                if (run > best[base + i]) { best[base + i] = run; from[base + i] = at; }
            }
            for (let i = 0; i < nd; i++) {
                let value = best[base + i] - KEY_FIT_JUMP_COST;
                let source = from[base + i];
                const low = Math.max(0, i - near);
                const high = Math.min(nd - 1, i + near);
                for (let j = low; j <= high; j++) {
                    const candidate = delta[base + j] - nearCost[Math.abs(i - j)];
                    if (candidate > value) { value = candidate; source = j; }
                }
                best[base + i] = value;
                from[base + i] = base + source;
            }
        }

        // Across keys, and the evidence.
        const next = this.#next;
        const back = new Int32Array(delta.length);
        let top = -Infinity;
        for (let s = 0; s < delta.length; s++) {
            const k = Math.floor(s / nd);
            const i = s - k * nd;
            let value = best[s];
            let source = from[s];
            for (let other = 0; other < keys; other++) {
                if (other === k) { continue; }
                const candidate = best[other * nd + i] - KEY_FIT_KEY_COST;
                if (candidate > value) { value = candidate; source = from[other * nd + i]; }
            }
            next[s] = value + this.#evidence[s];
            back[s] = source;
            if (next[s] > top) { top = next[s]; }
        }
        for (let s = 0; s < delta.length; s++) { next[s] -= top; }
        this.#next = delta;
        this.#delta = next;

        this.#back.push(back);
        while (this.#back.length > this.#horizon) {
            this.#back.shift();
            this.#backFirst++;
        }
    }

    /**
     * The frame where the path's key change at hop `hop` begins: the note onset, from
     * KEY_FIT_ONSET_SEARCH_SECONDS before the hop (but after the change before it) to the end of the
     * hop, after which the samples fit the new key best compared with the old one.
     */
    #placeChange(hop) {
        const end = this.#fitFrame(hop);
        const hopStart = end - HOP + 1;
        const previous = this.#changes[this.#changes.length - 1].frame;
        const lower = Math.max(previous + 1, hopStart - Math.round(KEY_FIT_ONSET_SEARCH_SECONDS * FRAME_RATE));
        if (lower > hopStart) { return hopStart; }
        const [start, stop] = this.#window(end, end - lower + 1);
        const shiftOf = (h) => this.#pathDrift[h] + 100 * this.#offsets[this.#pathKey[h]];
        const oldShift = shiftOf(hop - 1);
        const newShift = shiftOf(hop);
        const template = this.#template;
        const gains = [];
        const candidates = new Set([hopStart]);
        for (let i = start; i < stop; i++) {
            const bin = mod(Math.round(this.#cents[i]), OCTAVE);
            gains.push(template[mod(bin - newShift, OCTAVE)] - template[mod(bin - oldShift, OCTAVE)]);
            const onset = this.#tracks[i] >= 0 ? this.#onsets.get(this.#tracks[i]) : this.#frames[i];
            if (onset >= lower && onset <= end) { candidates.add(onset); }
        }
        let boundary = hopStart;
        let bestGain = -Infinity;
        for (const candidate of [...candidates].sort((a, b) => a - b)) {
            let gain = 0;
            for (let i = start; i < stop; i++) {
                if (this.#frames[i] >= candidate) { gain += gains[i - start]; }
            }
            if (gain > bestGain) {
                bestGain = gain;
                boundary = candidate;
            }
        }
        return boundary;
    }

    /**
     * The fit of hop `hop`: the short window's drift within KEY_FIT_JUMP of the path's drift, and the
     * spread. Every sample is judged in the key in effect at its own frame.
     */
    #evaluate(hop) {
        const frame = this.#fitFrame(hop);
        const [start, end] = this.#window(frame, this.#short);
        const count = end - start;
        if (this.#scratch.length < count) { this.#scratch = new Float64Array(2 * count); }
        // Cents in the starting key's terms: a sample in a key t semitones higher, lowered by 100 t.
        const cents = this.#scratch;
        for (let i = start; i < end; i++) {
            cents[i - start] = mod(this.#cents[i] - 100 * this.#offsets[this.#keyAt(this.#frames[i])], OCTAVE);
        }

        const centre = this.#pathDrift[hop];
        this.#refinedAround[hop] = centre;
        let drift = NaN;
        let spread = NaN;
        if (count >= KEY_FIT_MIN_DETECTIONS_PER_FRAME * this.#short) {
            drift = this.#shortDrift(cents, count, centre);
            spread = this.#spread(cents, count, Number.isFinite(drift) ? drift : centre);
        }
        return {
            index: hop, frame, time: frame * FRAME_DURATION,
            keyDrift: drift, spread, keyName: this.#names[this.#keyAt(frame)],
        };
    }

    /** The short window's drift: its best real peak within KEY_FIT_JUMP of `centre`, or NaN. */
    #shortDrift(cents, count, centre) {
        const low = Math.ceil(centre - KEY_FIT_JUMP) - 1;
        const high = Math.floor(centre + KEY_FIT_JUMP) + 1;
        const values = new Float64Array(high - low + 1);
        const template = this.#template;
        for (let i = 0; i < count; i++) {
            const bin = mod(Math.round(cents[i]), OCTAVE);
            for (let shift = low; shift <= high; shift++) {
                values[shift - low] += template[mod(bin - shift, OCTAVE)];
            }
        }
        const at = (shift) => values[shift - low];
        let best = NaN;
        let bestObjective = -Infinity;
        for (let shift = low + 1; shift < high; shift++) {
            if (!(at(shift) > 0 && at(shift - 1) <= at(shift) && at(shift + 1) <= at(shift))) { continue; }
            const objective = at(shift) * moveWeight(shift - centre);
            if (objective > bestObjective) {
                bestObjective = objective;
                best = shift;
            }
        }
        return best;
    }

    /** Median absolute deviation of the residuals against the scale shifted by `drift`. */
    #spread(cents, count, drift) {
        const residuals = new Float64Array(count);
        for (let i = 0; i < count; i++) {
            let smallest = Infinity;
            for (const note of this.#scale) {
                const deviation = wrapOctave(cents[i] - drift - note);
                if (Math.abs(deviation) < Math.abs(smallest)) { smallest = deviation; }
            }
            residuals[i] = smallest;
        }
        const centre = medianInPlace(residuals, count);
        for (let i = 0; i < count; i++) { residuals[i] = Math.abs(residuals[i] - centre); }
        return medianInPlace(residuals, count);
    }
}
