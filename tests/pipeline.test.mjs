// node tests/pipeline.test.mjs [baseline.json]
// Synthetic choir-like detections run through trackEnsemble. With a baseline file argument that does
// not exist yet, the result is written to it (run this before changing the pipeline); with one that
// exists, the result must be identical. Also checks that feeding the pipeline frame by frame, with a
// snapshot in between, gives the same result as feeding it in one go.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as pipelineModule from '../worker/ensemble-pipeline.js';

const { trackEnsemble, EnsemblePipeline, replayPeaks } = pipelineModule;

function lcg(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }

function syntheticPeaks(frames) {
    const random = lcg(7);
    const frame = []; const frequency = []; const salience = [];
    const notes = [196, 247, 294, 392];            // G3 B3 D4 G4, sung about 30 cents flat
    for (let f = 0; f < frames; f++) {
        const section = Math.floor(f / 400) % notes.length;
        for (let voice = 0; voice < 3; voice++) {
            if (random() < 0.08) { continue; }
            const base = notes[(section + voice) % notes.length];
            const cents = -30 + 15 * Math.sin(f / 40 + voice) + (random() - 0.5) * 12;
            frame.push(f);
            frequency.push(base * 2 ** (cents / 1200));
            salience.push(0.3 + 0.6 * random());
        }
    }
    return {
        frame: Int32Array.from(frame), frequency: Float64Array.from(frequency),
        salience: Float32Array.from(salience), count: frame.length,
    };
}

const FRAMES = 3000;
const peaks = syntheticPeaks(FRAMES);
const options = { key: '3b', keys: ['2b', '4b'], smoothness: 1 };
const result = trackEnsemble(peaks, FRAMES, options);
const plain = JSON.parse(JSON.stringify({
    time: result.time, keyDrift: result.keyDrift, spread: result.spread, keyName: result.keyName,
    samples: {
        count: result.samples.count, frame: Array.from(result.samples.frame),
        frequency: Array.from(result.samples.frequency), masked: Array.from(result.samples.masked),
        track: Array.from(result.samples.track),
    },
}));

let failures = 0;
function check(name, ok) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) { failures++; } }

check('the synthetic take produced fits and samples', result.time.length > 50 && result.samples.count > 1000);

const baseline = process.argv[2];
if (baseline) {
    if (existsSync(baseline)) {
        check('identical to the baseline', JSON.stringify(plain) === readFileSync(baseline, 'utf8'));
    } else {
        writeFileSync(baseline, JSON.stringify(plain));
        console.log(`baseline written to ${baseline}`);
    }
}

if (typeof EnsemblePipeline === 'function') {
    const pipeline = new EnsemblePipeline(options);
    let first = 0;
    const live = [];
    for (let f = 0; f < FRAMES; f++) {
        let last = first;
        while (last < peaks.count && peaks.frame[last] === f) { last++; }
        pipeline.pushFrame(f, peaks.frequency.subarray(first, last), peaks.salience.subarray(first, last));
        first = last;
        if (f % 500 === 0) { live.push(pipeline.snapshot()); }        // snapshots must not disturb it
    }
    const end = pipeline.snapshot();
    check('frame by frame with snapshots equals one go',
        JSON.stringify({ t: end.time, d: end.keyDrift, s: end.spread, k: end.keyName, n: end.samples.count })
        === JSON.stringify({ t: result.time, d: result.keyDrift, s: result.spread, k: result.keyName, n: result.samples.count }));
    check('earlier snapshots are shorter', live[1].time.length < end.time.length);

    // Replacing the pipeline by one rebuilt from the stored peaks (a key change during a take) and
    // carrying on must also agree.
    const rebuilt = new EnsemblePipeline(options);
    replayPeaks(rebuilt, peaks, FRAMES);
    check('replay equals one go', JSON.stringify(rebuilt.snapshot().keyDrift) === JSON.stringify(result.keyDrift));
}
process.exit(failures ? 1 : 0);
