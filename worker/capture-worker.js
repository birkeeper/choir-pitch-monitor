// Reads the microphone track with a MediaStreamTrackProcessor and hands the audio to the page in
// blocks (see capture-assembler.js). No AudioContext is involved, so the audio does not pass the
// hand-off into WebAudio where it lost whole 10 ms chunks.
//
// Chrome and Edge only have the processor on the page: the page makes it and sends its readable
// stream here. Safari only has it in a worker: the page sends a clone of the track and the processor
// is made here. From then on both are read the same way.
//
// In:  {type:'PROBE'}, {type:'START', readable | track, channels, blockFrames, maxBufferSize}, {type:'STOP'}
// Out: {type:'PROBE', processor} whether this worker has a MediaStreamTrackProcessor
//      {type:'READY', rate} at the first chunk, or {type:'UNSUPPORTED', reason}
//      {type:'BLOCK', samples, gaps} (samples transferred), {type:'PEAKS', peaks}
//      {type:'ENDED'} when the track ends, {type:'ERROR', message} when reading fails

import { CaptureAssembler } from './capture-assembler.js';

// The meter is drawn once a frame; peaks every 20 ms or so keep it lively without many messages.
const PEAK_INTERVAL_SECONDS = 0.02;

let reader = null;
let track = null;
let stopped = false;

async function start({ readable, track: given, channels, blockFrames, maxBufferSize }) {
    let stream = readable;
    if (!stream) {
        if (typeof MediaStreamTrackProcessor !== 'function') {
            post({ type: 'UNSUPPORTED', reason: 'no MediaStreamTrackProcessor in a worker' });
            return;
        }
        track = given;
        try {
            stream = new MediaStreamTrackProcessor({ track, maxBufferSize }).readable;
        } catch (error) {
            post({ type: 'UNSUPPORTED', reason: `the processor refused the audio track: ${error.message || String(error)}` });
            return;
        }
    }

    const assembler = new CaptureAssembler({
        channels,
        blockFrames,
        onBlock: (block, gaps) => self.postMessage({ type: 'BLOCK', samples: block, gaps }, [block.buffer]),
    });
    reader = stream.getReader();
    let ready = false;
    let sincePeaks = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) { break; }
            try {
                assembler.push(value);
                if (!ready) {
                    ready = true;
                    post({ type: 'READY', rate: assembler.rate });
                }
                sincePeaks += value.numberOfFrames;
            } finally {
                // Chrome stops delivering when chunks are kept open.
                value.close();
            }
            if (sincePeaks >= PEAK_INTERVAL_SECONDS * assembler.rate) {
                post({ type: 'PEAKS', peaks: assembler.takePeaks() });
                sincePeaks = 0;
            }
        }
        if (!stopped) { post({ type: 'ENDED' }); }
    } catch (error) {
        if (!stopped) { post({ type: 'ERROR', message: error.message || String(error) }); }
    }
}

function post(message) { self.postMessage(message); }

self.onmessage = (event) => {
    const data = event.data;
    if (data.type === 'PROBE') {
        post({ type: 'PROBE', processor: typeof MediaStreamTrackProcessor === 'function' });
    } else if (data.type === 'START') {
        start(data);
    } else if (data.type === 'STOP') {
        stopped = true;
        reader?.cancel().catch(() => {});
        track?.stop();
    }
};
