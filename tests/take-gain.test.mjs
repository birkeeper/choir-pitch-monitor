// node tests/take-gain.test.mjs
// The loudness of a take (worker/take-gain.js): the levels measured while recording, with claps left
// out of the voice level; the gain chosen from them; and the limiter, which must never let a sample
// above the ceiling.

await import('../worker/take-gain.js');
const { TakeLevels, chooseGain, limiterGains, ditherSource, wavHeader, CEILING, GR_MAX_DB, GAIN_MAX_DB } = globalThis.TakeGain;

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}
const db = (value) => 20 * Math.log10(value);
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

function lcg(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }

const RATE = 48000;

/** Singing: a few harmonics of a low note, amplitude `level`, mono. */
function singing(seconds, level, from = 0) {
    const out = new Float32Array(Math.round(seconds * RATE));
    for (let i = 0; i < out.length; i++) {
        const t = (from + i) / RATE;
        out[i] = level * (0.6 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 440 * t)
            + 0.1 * Math.sin(2 * Math.PI * 660 * t));
    }
    return out;
}

/** A clap: a burst of white noise (energy at all frequencies) decaying over about 15 ms. */
function addClap(signal, at, level, random) {
    const start = Math.round(at * RATE);
    for (let i = 0; i < Math.round(0.04 * RATE) && start + i < signal.length; i++) {
        signal[start + i] += level * (2 * random() - 1) * Math.exp(-i / (0.015 * RATE));
    }
}

function measure(signal, channels = 1, piece = 480) {
    const levels = new TakeLevels(RATE, channels);
    for (let i = 0; i < signal.length; i += piece) { levels.add(signal.subarray(i, i + piece)); }
    return levels;
}

// --- levels ---------------------------------------------------------------------------------------

{
    const signal = singing(5, 0.25);
    const levels = measure(signal).levels();
    check('singing only: voice level equals the peak', near(db(levels.voice), db(levels.peak), 0.2),
        `peak ${db(levels.peak).toFixed(2)}, voice ${db(levels.voice).toFixed(2)} dBFS`);
    check('singing only: clap suppression adds next to nothing',
        near(db(chooseGain(levels, true)), db(chooseGain(levels, false)), 0.2));
}

{
    const random = lcg(5);
    const signal = singing(10, 0.1);
    for (let k = 0; k < 15; k++) { addClap(signal, 0.5 + 0.6 * k, 0.8, random); }
    const levels = measure(signal).levels();
    const voicePeak = Math.max(...singing(1, 0.1).map(Math.abs));
    check('rhythmic claps: the peak is a clap', db(levels.peak) > db(voicePeak) + 10, `${db(levels.peak).toFixed(1)} dBFS`);
    // The decay of a clap counts once it is less than 8 dB above the singing, so that is the bound.
    check('rhythmic claps: the voice level is within 8 dB of the singing',
        db(levels.voice) >= db(voicePeak) - 0.5 && db(levels.voice) <= db(voicePeak) + 8.1,
        `voice ${db(levels.voice).toFixed(2)}, singing ${db(voicePeak).toFixed(2)} dBFS`);
    const plain = chooseGain(levels, false);
    const claps = chooseGain(levels, true);
    check('rhythmic claps: plain gain only reaches the clap', near(db(plain * levels.peak), -2, 1e-6));
    check('rhythmic claps: clap gain raises the singing more, within GR_max',
        claps > plain && db(claps * levels.peak) - -2 <= GR_MAX_DB + 1e-6,
        `${db(plain).toFixed(1)} vs ${db(claps).toFixed(1)} dB`);
}

/** A bang with nothing above 3 kHz: a decaying tone, as a hollow clap (770 Hz) or a thump (60 Hz). */
function addBang(signal, at, level, frequency, decay) {
    const start = Math.round(at * RATE);
    for (let i = 0; i < Math.round(4 * decay * RATE) && start + i < signal.length; i++) {
        signal[start + i] += level * Math.sin(2 * Math.PI * frequency * i / RATE) * Math.exp(-i / (decay * RATE));
    }
}

{
    // take_261224_17-53-57: these counted as singing when claps were told by their energy above 3 kHz.
    const voicePeak = Math.max(...singing(1, 0.1).map(Math.abs));
    for (const [name, frequency, decay] of [['hollow clap', 770, 0.01], ['low thump', 60, 0.08]]) {
        const signal = singing(6, 0.1);
        addBang(signal, 1.5, 0.7, frequency, decay);
        addBang(signal, 4, 0.7, frequency, decay);
        const levels = measure(signal).levels();
        // What is left of a bang less than 8 dB above the singing does count.
        check(`${name}: left out of the voice level`, db(levels.peak) > db(voicePeak) + 14
            && db(levels.voice) >= db(voicePeak) - 0.5 && db(levels.voice) <= db(voicePeak) + 8.1,
            `peak ${db(levels.peak).toFixed(1)}, voice ${db(levels.voice).toFixed(1)}, singing ${db(voicePeak).toFixed(1)} dBFS`);
    }
}

{
    // A loud passage is singing, not a bang: also at its very start, and at the end of the take.
    const signal = new Float32Array(8 * RATE);
    signal.set(singing(4, 0.05), 0);
    signal.set(singing(4, 0.5), 4 * RATE);
    const levels = measure(signal).levels();
    check('a loud passage counts as singing', near(db(levels.voice), db(levels.peak), 0.2),
        `peak ${db(levels.peak).toFixed(2)}, voice ${db(levels.voice).toFixed(2)} dBFS`);
}

{
    // Stereo, fed in odd-sized pieces: the same levels as in one go.
    const random = lcg(9);
    const mono = singing(3, 0.2);
    addClap(mono, 1.2, 0.9, random);
    const stereo = new Float32Array(mono.length * 2);
    for (let i = 0; i < mono.length; i++) { stereo[2 * i] = mono[i]; stereo[2 * i + 1] = 0.5 * mono[i]; }
    const a = measure(stereo, 2, 2 * 333).levels();
    const b = measure(stereo, 2, stereo.length).levels();
    check('levels do not depend on how the audio is cut', a.peak === b.peak && a.voice === b.voice);
}

{
    // Asking at a pause and carrying on gives the same as never asking.
    const signal = singing(2, 0.3);
    const asked = new TakeLevels(RATE, 1);
    asked.add(signal.subarray(0, 12345));
    asked.levels();
    asked.add(signal.subarray(12345));
    const once = measure(signal).levels();
    const after = asked.levels();
    check('levels() can be asked during the take', after.peak === once.peak && after.voice === once.voice);
}

{
    const levels = measure(new Float32Array(RATE)).levels();
    check('silence: gain 1', chooseGain(levels, false) === 1 && chooseGain(levels, true) === 1);
    const quiet = measure(singing(1, 1e-4)).levels();
    check('near silence: gain capped', near(db(chooseGain(quiet, true)), GAIN_MAX_DB, 1e-6));
    const clipped = { peak: 1, voice: 1 };
    check('a clipped take is turned down to -2 dBFS', near(db(chooseGain(clipped, false)), -2, 1e-9));
}

// --- limiter --------------------------------------------------------------------------------------

{
    // 10 s of 0.5 ms blocks: quiet, then 0.5 s with claps above the ceiling, then quiet again.
    const random = lcg(21);
    const n = 20000;
    const peaks = new Float32Array(n);
    for (let i = 0; i < n; i++) { peaks[i] = 0.5 * random(); }
    for (let k = 0; k < 10; k++) {
        const at = 8000 + Math.floor(random() * 1000);
        for (let j = 0; j < 8; j++) { peaks[at + j] = CEILING * (1 + 3 * random()); }
    }
    const original = Float32Array.from(peaks);
    const gains = limiterGains(peaks, 0.0005);
    // A sample in block k is interpolated between the gains of blocks k-1..k+1 (centres either side).
    let worst = 0;
    for (let i = 0; i < n; i++) {
        const highest = Math.max(gains[i], gains[Math.max(0, i - 1)], gains[Math.min(n - 1, i + 1)]);
        worst = Math.max(worst, original[i] * highest);
    }
    check('limiter: no block above the ceiling, even interpolated', worst <= CEILING * (1 + 1e-6), `${db(worst).toFixed(3)} dBFS`);
    const before = gains.subarray(0, 8000 - 20);
    check('limiter: nothing changes before the claps but the 5 ms ramp', before.every((g) => g === 1));
    const after = gains.subarray(9010 + 6000);     // 3 s after the last clap
    check('limiter: recovered 3 s after the claps', after.every((g) => g > 0.995), `${db(Math.min(...after)).toFixed(3)} dB`);
}

{
    const gains = limiterGains(new Float32Array(100).fill(0.3), 0.0005);
    check('limiter: nothing above the ceiling, nothing changed', gains.every((g) => g === 1));
}

// --- dither and header ----------------------------------------------------------------------------

{
    const dither = ditherSource();
    let low = 0; let high = 0; let sum = 0;
    for (let i = 0; i < 100000; i++) { const d = dither(); low = Math.min(low, d); high = Math.max(high, d); sum += d; }
    check('dither: -1..1 LSB, mean 0', low > -1 && high < 1 && Math.abs(sum / 100000) < 0.01);
    const header = new DataView(wavHeader({ rate: 48000, channels: 2, bits: 24, dataBytes: 600 }).buffer);
    check('WAV header: 24-bit stereo', header.getUint16(34, true) === 24 && header.getUint16(32, true) === 6
        && header.getUint32(28, true) === 48000 * 6 && header.getUint32(40, true) === 600 && header.getUint32(4, true) === 636);
}

process.exit(failures ? 1 : 0);
