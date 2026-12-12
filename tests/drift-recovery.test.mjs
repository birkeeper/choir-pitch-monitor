// node tests/drift-recovery.test.mjs
// The drift must come back to the notes after people talk. A choir holds a chord (C3 G3 C4 D4 E4,
// key 0) 40 cents flat, then two voices talk for two minutes in gliding syllables, then the chord
// returns, now 105 cents flat. Whatever the drift reads while they talk, a few seconds into the
// chord it must be -105. Run with three random seeds.
//
// Before the whole drift range (KEY_FIT_DRIFT_MIN..KEY_FIT_DRIFT_MAX) was searched, the fit could
// only move KEY_FIT_JUMP per step: in this test it stayed 300 or 500 cents off for seeds 2 and 3,
// and in a real rehearsal it read -800 on a final chord that was -105.

import { EnsembleTracker } from '../worker/ensemble.js';
import { FRAME_RATE } from '../constants.js';

function lcg(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }

const START = -40;
const END = -105;
const CHORD = [48, 55, 60, 62, 64];   // C3 G3 C4 D4 E4, MIDI
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

function run(seed) {
    const random = lcg(seed);
    // One frame of the chord, each voice a few cents around the drift, now and then undetected.
    const chord = (drift) => () => CHORD.filter(() => random() > 0.05)
        .map((note) => hz(note + (drift + (random() - 0.5) * 16) / 100));
    // One frame of two people talking: syllables of 0.1 to 0.35 s, each gliding from a random pitch.
    let syllable = { start: 0, length: 0 };
    const talk = (frame) => {
        if (frame - syllable.start >= syllable.length) {
            syllable = {
                start: frame,
                pitches: [0, 1].map(() => 45 + 15 * random()),
                glides: [0, 1].map(() => (random() - 0.5) * 0.4),
                length: Math.round((0.1 + 0.25 * random()) * FRAME_RATE),
            };
        }
        if (random() < 0.2) { return []; }   // pauses between words
        return syllable.pitches.map((pitch, i) => hz(pitch + syllable.glides[i] * (frame - syllable.start)));
    };

    const sections = [
        { seconds: 20, frame: chord(START), drift: START },
        { seconds: 120, frame: talk },
        { seconds: 10, frame: chord(END), drift: END },
    ];
    const tracker = new EnsembleTracker({ key: '0' });
    const fits = [];
    let frame = 0;
    for (const section of sections) {
        section.start = frame / FRAME_RATE;
        for (const end = frame + Math.round(section.seconds * FRAME_RATE); frame < end; frame++) {
            for (const fit of tracker.push(frame, section.frame(frame))) { fits[fit.index] = fit; }
        }
        section.end = frame / FRAME_RATE;
    }
    // From 5 s into a section to its end: how far the drift was from where it should be, at worst.
    const worst = (section, settle = 5) => Math.max(...fits
        .filter((fit) => fit.time >= section.start + settle && fit.time < section.end)
        .map((fit) => fit.keyDrift).filter(Number.isFinite)
        .map((drift) => Math.abs(drift - (section.drift ?? 0))));
    return { first: worst(sections[0]), talk: worst(sections[1], 0), again: worst(sections[2]) };
}

let failures = 0;
function check(name, ok) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) { failures++; } }

for (const seed of [1, 2, 3]) {
    const { first, talk, again } = run(seed);
    check(`seed ${seed}: the first chord reads ${START} (worst ${first.toFixed(0)} cents off)`, first <= 15);
    console.log(`     seed ${seed}: while talking the drift strayed up to ${talk.toFixed(0)} cents from pitch`);
    check(`seed ${seed}: 5 s into the chord again it reads ${END} (worst ${again.toFixed(0)} cents off)`, again <= 15);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
