// node tests/capture-assembler.test.mjs
// Runs worker/capture-assembler.js on stand-in AudioData chunks: a clean stream, a lost chunk, jitter,
// a single late timestamp, slow clock drift, a mono track on stereo blocks, a long gap across blocks,
// and the peaks.

import { CaptureAssembler } from '../worker/capture-assembler.js';

let failures = 0;
function check(name, ok, detail = '') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) { failures++; }
}

const RATE = 48000;
const CHUNK = 480;          // 10 ms, as Chrome delivers
const BLOCK = 4096;

/** A stand-in for AudioData: f32-planar, sample value = channel * 1e6 + frame index in the stream. */
function chunk(start, frames, timestampUs, channels = 2) {
    return {
        numberOfFrames: frames,
        numberOfChannels: channels,
        sampleRate: RATE,
        timestamp: timestampUs,
        copyTo(destination, { planeIndex, frameOffset = 0, frameCount = frames, format }) {
            if (format !== 'f32-planar') { throw new Error(`unexpected format ${format}`); }
            for (let i = 0; i < frameCount; i++) { destination[i] = (planeIndex * 1e6 + start + frameOffset + i) / 1e7; }
        },
    };
}

/** Feed `count` chunks; `skip` lists chunk indices that are lost, `jitter(i)` shifts timestamps (µs). */
function run({ count, skip = [], jitter = () => 0, drift = 0, channels = 2, sourceChannels = 2 }) {
    const blocks = [];
    const gaps = [];
    let emitted = 0;
    const assembler = new CaptureAssembler({
        channels,
        blockFrames: BLOCK,
        onBlock: (block, blockGaps) => {
            for (const gap of blockGaps) { gaps.push({ at: emitted + gap.offset, frames: gap.frames }); }
            blocks.push(block);
            emitted += BLOCK;
        },
    });
    for (let i = 0; i < count; i++) {
        if (skip.includes(i)) { continue; }
        const t = (i * CHUNK / RATE) * 1e6 * (1 + drift) + jitter(i) + 1234567;
        assembler.push(chunk(i * CHUNK, CHUNK, t, sourceChannels));
    }
    return { assembler, blocks, gaps };
}

/** Flatten channel 0 of the blocks. */
function channel0(blocks, channels = 2) {
    const out = [];
    for (const block of blocks) { for (let i = 0; i < block.length; i += channels) { out.push(block[i]); } }
    return out;
}

{
    const { assembler, blocks, gaps } = run({ count: 100 });
    const left = channel0(blocks);
    const exact = left.every((value, i) => Math.abs(value - i / 1e7) < 1e-9);
    const right = blocks[0][1];
    check('clean stream: blocks of 4096 frames', blocks.every((b) => b.length === 2 * BLOCK), `${blocks.length} blocks`);
    check('clean stream: every sample in order', exact);
    check('clean stream: interleaved channels', right === Math.fround(1e6 / 1e7));
    check('clean stream: no gaps', gaps.length === 0 && assembler.gapCount === 0);
}

{
    const { assembler, blocks, gaps } = run({ count: 100, skip: [20] });
    const left = channel0(blocks);
    const at = 20 * CHUNK;
    const silent = left.slice(at, at + CHUNK).every((value) => value === 0);
    const after = Math.abs(left[at + CHUNK] - (21 * CHUNK) / 1e7) < 1e-9;
    check('lost chunk: one gap reported', gaps.length === 1 && assembler.gapCount === 1, JSON.stringify(gaps));
    check('lost chunk: at the right frame, one chunk long', gaps[0]?.at === at && gaps[0]?.frames === CHUNK);
    check('lost chunk: filled with silence', silent);
    check('lost chunk: what follows keeps its place on the timeline', after);
}

{
    const { gaps } = run({ count: 400, skip: [50, 51, 52] });
    check('three chunks lost together: one gap of 30 ms', gaps.length === 1 && gaps[0].frames === 3 * CHUNK, JSON.stringify(gaps));
}

{
    // ±2 ms of jitter on every chunk, alternating, is not a gap.
    const { gaps } = run({ count: 400, jitter: (i) => (i % 2 ? 2000 : -2000) });
    check('jitter of 2 ms: no gaps', gaps.length === 0, `${gaps.length} gaps`);
}

{
    // One chunk stamped 6 ms late with its audio on time (seen on Windows): not a gap.
    const { blocks, gaps } = run({ count: 400, jitter: (i) => (i === 50 ? 6000 : 0) });
    const left = channel0(blocks);
    const exact = left.every((value, i) => Math.abs(value - i / 1e7) < 1e-9);
    check('one late timestamp: no gap', gaps.length === 0, JSON.stringify(gaps));
    check('one late timestamp: every sample in order', exact);
}

{
    // Jitter of up to 4 ms either way on every chunk, at random: not a gap.
    let seed = 1;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const { gaps } = run({ count: 2000, jitter: () => (random() - 0.5) * 8000 });
    check('random jitter of ±4 ms: no gaps', gaps.length === 0, `${gaps.length} gaps`);
}

{
    // A lost chunk while the timestamps jitter by ±2 ms: still found, about one chunk long.
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const { gaps } = run({ count: 400, skip: [100], jitter: () => (random() - 0.5) * 4000 });
    const ms = gaps.map((gap) => (gap.frames / RATE) * 1000);
    check('lost chunk under jitter: one gap of about 10 ms', gaps.length === 1 && Math.abs(ms[0] - 10) <= 2, JSON.stringify(ms));
}

{
    // A timestamp clock 100 ppm fast: 36 ms over a minute, but never a jump.
    const { gaps } = run({ count: 6000, drift: 1e-4 });
    check('100 ppm clock drift over a minute: no gaps', gaps.length === 0, `${gaps.length} gaps`);
}

{
    const { blocks } = run({ count: 20, sourceChannels: 1 });
    check('mono track on stereo blocks: both channels carry it', blocks[0][0] === blocks[0][1] && blocks[0][2] === blocks[0][3]);
}

{
    const { blocks } = run({ count: 20, channels: 1 });
    check('mono blocks: one sample a frame', blocks[0].length === BLOCK && Math.abs(blocks[0][5] - 5 / 1e7) < 1e-9);
}

{
    // 30 lost chunks (300 ms = 14400 frames) cross several blocks.
    const lost = Array.from({ length: 30 }, (_, k) => 10 + k);
    const { blocks, gaps } = run({ count: 200, skip: lost });
    const left = channel0(blocks);
    const silent = left.slice(10 * CHUNK, 40 * CHUNK).every((value) => value === 0);
    check('long gap across blocks: one gap, silence throughout', gaps.length === 1 && gaps[0].frames === 30 * CHUNK && silent);
    check('long gap across blocks: total length kept', left.length === Math.floor((200 * CHUNK) / BLOCK) * BLOCK);
}

{
    const assembler = new CaptureAssembler({ channels: 2, blockFrames: BLOCK, onBlock: () => {} });
    // The first chunk is held until the next arrives.
    assembler.push(chunk(1000, CHUNK, 0));
    assembler.push(chunk(1000 + CHUNK, CHUNK, 10000));
    const peaks = assembler.takePeaks();
    const again = assembler.takePeaks();
    check('peaks: the highest magnitude per channel', Math.abs(peaks[0] - (1000 + CHUNK - 1) / 1e7) < 1e-9 && peaks[1] > 0.1);
    check('peaks: reset after reading', again[0] === 0 && again[1] === 0);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
