// Takes in the microphone's audio and hands it to the page in blocks (see capture-assembler.js), with
// the level for the meter. The audio comes from one of two sources; everything after is the same.
//
// - The track (Chrome, Edge): a MediaStreamTrackProcessor, made on the page, whose readable stream is
//   sent here. No AudioContext is involved, so the audio does not pass the hand-off into WebAudio
//   where it lost whole 10 ms chunks on Windows. A browser that has the processor in a worker only is
//   sent a clone of the track instead, and the processor is made here.
// - The worklet (Safari, whose processor takes video only): capture-worklet.js on the audio thread,
//   which posts chunks straight here through a MessagePort. Their times come from the sample count,
//   so audio lost before the worklet cannot be found on this source.
//
// In:  {type:'PROBE'}
//      {type:'START', readable | track | port, channels, blockFrames, maxBufferSize, rate (port only)}
//      {type:'STOP'}
// Out: {type:'PROBE', processor} whether this worker has a MediaStreamTrackProcessor
//      {type:'READY', rate} at the first chunk, or {type:'UNSUPPORTED', reason}
//      {type:'BLOCK', samples, gaps} (samples transferred), {type:'PEAKS', peaks}
//      {type:'ENDED'} when the track ends, {type:'ERROR', message} when reading fails

import { CaptureAssembler } from './capture-assembler.js';

// The meter is drawn once a frame; peaks every 20 ms or so keep it lively without many messages.
const PEAK_INTERVAL_SECONDS = 0.02;

let reader = null;
let track = null;
let port = null;
let stopped = false;

function start({ readable, track: givenTrack, port: givenPort, rate, channels, blockFrames, maxBufferSize }) {
    const assembler = new CaptureAssembler({
        channels,
        blockFrames,
        onBlock: (block, gaps) => self.postMessage({ type: 'BLOCK', samples: block, gaps }, [block.buffer]),
    });
    let ready = false;
    let sincePeaks = 0;
    const take = (chunk) => {
        assembler.push(chunk);
        if (!ready) {
            ready = true;
            post({ type: 'READY', rate: assembler.rate });
        }
        sincePeaks += chunk.numberOfFrames;
        if (sincePeaks >= PEAK_INTERVAL_SECONDS * assembler.rate) {
            post({ type: 'PEAKS', peaks: assembler.takePeaks() });
            sincePeaks = 0;
        }
    };

    if (givenPort) {
        port = givenPort;
        // A chunk of the worklet in the shape of an AudioData, as far as the assembler uses one.
        port.onmessage = (event) => {
            if (stopped) { return; }
            const { planes, frames, frame } = event.data;
            take({
                numberOfFrames: frames,
                numberOfChannels: planes.length,
                sampleRate: rate,
                timestamp: (frame / rate) * 1e6,
                copyTo: (destination, { planeIndex }) => destination.set(planes[planeIndex]),
            });
        };
        return;
    }

    let stream = readable;
    if (!stream) {
        if (typeof MediaStreamTrackProcessor !== 'function') {
            givenTrack.stop();
            post({ type: 'UNSUPPORTED', reason: 'no MediaStreamTrackProcessor in a worker' });
            return;
        }
        try {
            stream = new MediaStreamTrackProcessor({ track: givenTrack, maxBufferSize }).readable;
            track = givenTrack;
        } catch (error) {
            givenTrack.stop();
            post({ type: 'UNSUPPORTED', reason: `the processor refused the audio track: ${error.message || String(error)}` });
            return;
        }
    }
    read(stream, take);
}

async function read(stream, take) {
    reader = stream.getReader();
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) { break; }
            try {
                take(value);
            } finally {
                // Chrome stops delivering when chunks are kept open.
                value.close();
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
        port?.close();
    }
};
