// Analysis worker: mono 22050 Hz samples in, salience map out.
//
// The NMP model computes its own CQT and harmonic stacking internally, so there is no feature
// extraction stage here -- the worker hands raw audio to the model and nothing else.
//
// It deliberately stops at the salience map rather than returning finished notes: peak picking is
// cheap, and keeping it on the main thread means the threshold, the tuning band and sub-bin
// refinement can be changed and re-exported instantly, without touching the GPU again.

import { SalienceModel } from './salience-model.js';
import { selectBackend } from './backend.js';
import { SAMPLE_RATE, DEFAULT_THRESHOLD } from '../constants.js';
import { LiveAnalyser } from './live-analyser.js';

let model = null;
let backend = null;
let cancelled = false;
let loading = null;
let live = null;

// Live audio can arrive while the model is still loading, so loading is shared.
function ensureLoaded() {
    if (model) { return Promise.resolve(); }
    loading ??= (async () => {
        post({ type: 'STATUS', message: 'Loading model...' });
        backend = await selectBackend();
        model = await SalienceModel.load();
        post({
            type: 'READY',
            backend,
            source: {
                architecture: 'NMP salience (Bittner et al. 2022)',
                weights: 'model/distill04_salience_tfjs/',
            },
            defaultThreshold: DEFAULT_THRESHOLD,
            plan: model.plan,
        });
    })().catch((error) => { loading = null; throw error; });
    return loading;
}

function post(message, transfer) {
    self.postMessage(message, transfer || []);
}

function reportLiveError(error) {
    post({ type: 'ERROR', message: error.message, stack: error.stack });
}

self.onmessage = async (event) => {
    const { type } = event.data;

    if (type === 'CANCEL') {
        cancelled = true;
        return;
    }

    // Live analysis of a microphone stream: LIVE_START, LIVE_AUDIO blocks, then LIVE_STOP (which
    // finishes the tail and answers LIVE_DONE) or LIVE_ABORT. The analyser exists from LIVE_START
    // on, so audio that arrives while the model loads is kept.
    if (type === 'LIVE_START') {
        live?.abort();
        const analyser = new LiveAnalyser(null, post, event.data.inputRate, event.data.channels);
        live = analyser;
        try {
            await ensureLoaded();
            analyser.setModel(model);
            analyser.kick()?.catch(reportLiveError);
        } catch (error) {
            post({ type: 'ERROR', message: error.message, stack: error.stack });
        }
        return;
    }

    if (type === 'LIVE_AUDIO') {
        if (!live) { return; }
        live.push(new Float32Array(event.data.samples));
        live.kick()?.catch(reportLiveError);
        return;
    }

    if (type === 'LIVE_STOP') {
        const analyser = live;
        if (!analyser) { return; }
        try {
            await ensureLoaded();
            analyser.setModel(model);
            const result = await analyser.finish();
            post({ type: 'LIVE_DONE', frames: result.frames, samples: result.samples, backend });
        } catch (error) {
            reportLiveError(error);
        }
        if (live === analyser) { live = null; }
        return;
    }

    if (type === 'LIVE_ABORT') {
        live?.abort();
        live = null;
        return;
    }

    if (type === 'ANALYSE') {
        cancelled = false;
        const samples = new Float32Array(event.data.samples);
        try {
            await ensureLoaded();

            const started = performance.now();
            const result = await model.analyse(
                samples,
                (done, total) => post({ type: 'PROGRESS', stage: 'inference', done, total }),
                () => cancelled,
            );
            if (!result) { post({ type: 'CANCELLED' }); return; }
            const seconds = (performance.now() - started) / 1000;

            const audioSeconds = samples.length / SAMPLE_RATE;
            post({
                type: 'RESULT',
                salience: result.salience.buffer,
                frames: result.frames,
                audioSeconds,
                backend,
                timing: {
                    inference: seconds,
                    total: seconds,
                    realTimeFactor: audioSeconds / seconds,
                },
            }, [result.salience.buffer]);
        } catch (error) {
            post({ type: 'ERROR', message: error.message, stack: error.stack });
        }
    }
};
