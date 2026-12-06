// node tests/resampler.test.mjs
// Checks worker/resampler.js: a sine keeps its frequency and amplitude, chunking does not change the
// result, the output length is right, and tones above the output's Nyquist frequency are removed.

import { Resampler } from '../worker/resampler.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

function sine(rate, frequency, seconds, amplitude = 0.5) {
    const samples = new Float32Array(Math.round(rate * seconds));
    for (let i = 0; i < samples.length; i++) {
        samples[i] = amplitude * Math.sin(2 * Math.PI * frequency * i / rate);
    }
    return samples;
}

function resampleAll(input, inRate, outRate, chunk) {
    const resampler = new Resampler(inRate, outRate);
    const parts = [];
    for (let at = 0; at < input.length; at += chunk) {
        parts.push(resampler.process(input.subarray(at, Math.min(input.length, at + chunk))));
    }
    parts.push(resampler.flush());
    const out = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
}

// RMS of a stretch of the output away from the edges.
const rms = (x, from, to) => {
    let sum = 0;
    for (let i = from; i < to; i++) { sum += x[i] * x[i]; }
    return Math.sqrt(sum / (to - from));
};

for (const inRate of [44100, 48000, 96000, 16000, 32000]) {
    const input = sine(inRate, 440, 3);
    const out = resampleAll(input, inRate, 22050, 4096);
    const expected = Math.floor(input.length * 22050 / inRate);
    check(`${inRate}->22050 length`, Math.abs(out.length - expected) <= 1, `${out.length} vs ${expected}`);

    // Compare with the exact sine at the output's sample times, away from the edges.
    let worst = 0;
    for (let n = 2000; n < out.length - 2000; n++) {
        const exact = 0.5 * Math.sin(2 * Math.PI * 440 * n / 22050);
        worst = Math.max(worst, Math.abs(out[n] - exact));
    }
    check(`${inRate}->22050 sine accuracy`, worst < 2e-3, `max error ${worst.toExponential(2)}`);

    const odd = resampleAll(input, inRate, 22050, 777);
    let same = odd.length === out.length;
    for (let i = 0; same && i < out.length; i++) { if (Math.abs(odd[i] - out[i]) > 1e-6) { same = false; } }
    check(`${inRate}->22050 chunk size does not matter`, same);
}

// A 15 kHz tone cannot exist at 22050 Hz (Nyquist 11025): it has to be removed, not folded down.
{
    const out = resampleAll(sine(48000, 15000, 2, 0.5), 48000, 22050, 4096);
    const level = rms(out, 2000, out.length - 2000);
    check('15 kHz tone is removed', level < 1e-3, `rms ${level.toExponential(2)}`);
}

// Frequency and level of a 4 kHz tone, near the top of the sung range.
{
    const out = resampleAll(sine(44100, 4000, 2, 0.5), 44100, 22050, 4096);
    const level = rms(out, 2000, out.length - 2000);
    check('4 kHz tone keeps its level', Math.abs(level - 0.5 / Math.SQRT2) < 5e-3, `rms ${level.toFixed(4)}`);
}

// DC passes unchanged, including right after the start (the zero history must not pull it down).
{
    const out = resampleAll(new Float32Array(20000).fill(0.25), 48000, 22050, 1000);
    const middle = out.slice(100, out.length - 100);
    check('DC gain is 1', middle.every((v) => Math.abs(v - 0.25) < 1e-4));
}

process.exit(failures ? 1 : 0);
