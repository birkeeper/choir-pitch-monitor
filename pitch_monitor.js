// App shell: load a recording, run the analysis worker, find pitch tracks, and show the ensemble's
// drift, spread and key and the pitches of the tracks.
//
// Everything after the worker's salience map is causal and fed frame by frame (worker/pitch-tracker.js
// and worker/ensemble.js, run by worker/ensemble-pipeline.js), so a recording is reviewed with
// exactly the numbers a live run would have shown at each moment.

import { AudioSource } from './js/audio-source.js';
import {
    getFileOpenSvg, getPlaySvg, getPauseSvg, getRecordSvg, getStopSvg, getMicSvg, getEmptyMicSvg,
} from './js/icons.js';
import { Microphone, listDevices } from './js/microphone.js';
import { LevelMeter } from './js/level-meter.js';
import { extractPeaks } from './worker/notes.js';
import { KEY_SIGNATURES } from './worker/ensemble.js';
import { trackEnsemble } from './worker/ensemble-pipeline.js';
import { TimeAxis } from './js/time-axis.js';
import { latestIndex, formatCents } from './js/time-chart.js';
import { EnsembleChart } from './js/ensemble-chart.js';
import { PitchChart } from './js/pitch-chart.js';
import { buildPitchData } from './js/pitch-data.js';
import {
    SAMPLE_RATE, FRAME_RATE, CENTS_PER_BIN, N_BINS, REFERENCE_A4,
    DEFAULT_THRESHOLD, DEFAULT_REFINE, FISHEYE_MAGNIFICATION_MAX,
    KEY_FIT_SMOOTHNESS_MIN, KEY_FIT_SMOOTHNESS_MAX, KEY_FIT_SMOOTHNESS_STEP,
    KEY_FIT_SMOOTHNESS_DEFAULT, PLAYBACK_RATE_MIN, PLAYBACK_RATE_MAX, PLAYBACK_RATE_STEP,
} from './constants.js';

// Set by version.js, which the page loads before this module; it also names the service worker's cache.
const VERSION = self.APP_VERSION;

const elements = {
    version: document.getElementById('version'),
    alerts: document.getElementById('alertPlaceholder'),
    input: document.getElementById('audio_input'),
    inputLabel: document.getElementById('audio_input-label'),
    cancel: document.getElementById('cancel'),
    message: document.getElementById('message'),
    progressBar: document.getElementById('progressBar'),
    progressLabel: document.getElementById('progressLabel'),
    player: document.getElementById('player'),
    audio: document.getElementById('audioElement'),
    pause: document.getElementById('pause'),
    pauseLabel: document.getElementById('pause-label'),
    progress: document.getElementById('progress'),
    currentTime: document.getElementById('currentTime'),
    totalTime: document.getElementById('totalTime'),
    outputSetting: document.getElementById('outputDeviceSetting'),
    outputDevice: document.getElementById('outputDevice'),
    record: document.getElementById('record'),
    stop: document.getElementById('stop'),
    inputDevice: document.getElementById('inputDevice'),
    inputFormat: document.getElementById('inputFormat'),
    micToggle: document.getElementById('micToggle'),
    meter: document.getElementById('levelMeter'),
    speed: document.getElementById('speed'),
    speedValue: document.getElementById('speedValue'),
    key: document.getElementById('key'),
    otherKeys: document.getElementById('otherKeys'),
    otherKeysButton: document.getElementById('otherKeysButton'),
    smoothness: document.getElementById('smoothness'),
    smoothnessValue: document.getElementById('smoothnessValue'),
    zoom: document.getElementById('zoom'),
    zoomValue: document.getElementById('zoomValue'),
    driftNow: document.getElementById('driftNow'),
    spreadNow: document.getElementById('spreadNow'),
    keyNow: document.getElementById('keyNow'),
    chart: document.getElementById('ensembleChart'),
    chartTooltip: document.getElementById('chartTooltip'),
    pitchChart: document.getElementById('pitchChart'),
    pitchTooltip: document.getElementById('pitchTooltip'),
};

const ICON_SIZE_PX = 24;
elements.inputLabel.innerHTML = getFileOpenSvg(ICON_SIZE_PX);
elements.pauseLabel.innerHTML = getPlaySvg(ICON_SIZE_PX);
elements.record.innerHTML = getRecordSvg(ICON_SIZE_PX);
elements.stop.innerHTML = getStopSvg(ICON_SIZE_PX);
elements.micToggle.innerHTML = getEmptyMicSvg(ICON_SIZE_PX);

elements.version.textContent = VERSION;

for (const key of KEY_SIGNATURES) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = key;
    elements.key.appendChild(option);
}
elements.key.value = 'none';
// The other keys are a menu of check boxes, so that any number can be ticked.
const otherKeyBoxes = [];
for (const key of KEY_SIGNATURES) {
    if (key === 'none') { continue; }
    const item = document.createElement('label');
    item.className = 'dropdown-item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'form-check-input m-0';
    box.value = key;
    item.append(box, key);
    elements.otherKeys.appendChild(item);
    otherKeyBoxes.push(box);
}
updateOtherKeys();

Object.assign(elements.speed, {
    min: PLAYBACK_RATE_MIN, max: PLAYBACK_RATE_MAX, step: PLAYBACK_RATE_STEP, value: 1,
});
Object.assign(elements.smoothness, {
    min: KEY_FIT_SMOOTHNESS_MIN, max: KEY_FIT_SMOOTHNESS_MAX, step: KEY_FIT_SMOOTHNESS_STEP,
    value: KEY_FIT_SMOOTHNESS_DEFAULT,
});

// One time axis for both charts: they share the zoom, the playhead and the cursor.
const axis = new TimeAxis();
const seek = (seconds) => {
    elements.audio.currentTime = seconds;
    showPlayhead();
};
const ensembleChart = new EnsembleChart(elements.chart, elements.chartTooltip, axis, seek);
const pitchChart = new PitchChart(elements.pitchChart, elements.pitchTooltip, axis, seek);

/** Everything about the recording currently loaded. Null until one is analysed. */
let session = null;
let worker = null;
let analysing = false;
let decoding = false;
let cancelDecoding = false;

/** Show a dismissible alert. `id` names it; `onClosed` is called once it has been dismissed. */
function alertUser(message, variant = 'danger', id = null, onClosed = null) {
    const wrapper = document.createElement('div');
    if (id) { wrapper.id = id; }
    if (onClosed) { wrapper.addEventListener('closed.bs.alert', onClosed); }
    wrapper.className = `alert alert-${variant} alert-dismissible fade show py-2`;
    wrapper.setAttribute('role', 'alert');
    wrapper.textContent = message;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn-close';
    close.setAttribute('data-bs-dismiss', 'alert');
    wrapper.appendChild(close);
    elements.alerts.appendChild(wrapper);
}

/**
 * While a recording is being loaded (decoded and analysed) the Load button gives way to Cancel, in
 * the same place; either way only one of the two is shown.
 */
function setLoading(loading) {
    elements.inputLabel.classList.toggle('d-none', loading);
    elements.cancel.classList.toggle('d-none', !loading);
    elements.micToggle.disabled = loading;
}

function setProgress(fraction, label) {
    elements.progressBar.style.width = `${Math.round(100 * fraction)}%`;
    elements.progressLabel.textContent = label;
}

function ensureWorker() {
    if (worker) { return worker; }
    worker = new Worker('./worker/analysis-worker.js', { type: 'module' });
    worker.onerror = (event) => {
        analysing = false;
        setLoading(false);
        alertUser(`Analysis worker failed to start: ${event.message}`);
    };
    return worker;
}

// Inference is the only stage; the model computes its own CQT internally.

/** The line next to the Load button: the name of the loaded recording, and nothing else. */
const HINT = 'Choose a FLAC, WAV or MP3 recording.';
function setMessage(text) {
    elements.message.textContent = text;
}

// Debug information is only shown when the page is opened with ?DEBUG=true.
const DEBUG = new URLSearchParams(window.location.search).get('DEBUG') === 'true';
const debugLines = [];

/** Add a line to the debug info panel, creating the panel at the top of the page on first use. */
function debugInfo(text) {
    if (!DEBUG) { return; }
    debugLines.push(`DEBUG - ${text}`);
    let panel = document.getElementById('debugPanel');
    if (!panel) {
        panel = document.createElement('div');
        panel.id = 'debugPanel';
        panel.className = 'alert alert-info py-2 mb-0';
        panel.setAttribute('role', 'status');
        panel.style.whiteSpace = 'pre-line';
        elements.alerts.appendChild(panel);
    }
    panel.textContent = debugLines.join('\n');
}

/** Start the panel afresh for a new recording. */
function clearDebugInfo() {
    debugLines.length = 0;
    document.getElementById('debugPanel')?.remove();
}

async function analyse(file) {
    if (analysing || decoding) { return; }
    stopLive();

    if (session) {
        session.source.dispose();
        session = null;
    }
    elements.player.classList.add('d-none');
    showRecording(null);
    askForKey();
    clearDebugInfo();

    let source;
    decoding = true;
    cancelDecoding = false;
    setLoading(true);
    try {
        setProgress(0, 'decoding');
        setMessage('');
        debugInfo('decoding...');
        source = await AudioSource.load(file);
    } catch (error) {
        decoding = false;
        setLoading(false);
        setProgress(0, 'idle');
        setMessage(HINT);
        if (!cancelDecoding) { alertUser(error.message); }
        return;
    }
    decoding = false;
    // Decoding cannot be interrupted, so a cancel made during it takes effect once it is done.
    if (cancelDecoding) {
        source.dispose();
        setLoading(false);
        setProgress(0, 'cancelled');
        setMessage(HINT);
        debugInfo('loading cancelled');
        return;
    }

    setMessage(source.info.name);
    debugInfo(`${source.info.name} - ${formatDuration(source.duration)}, `
        + `${source.info.decodedChannels} channel(s) decoded to mono at ${SAMPLE_RATE} Hz`);
    elements.audio.src = source.objectUrl;
    elements.player.classList.remove('d-none');
    elements.speed.value = '1';
    applyPlaybackRate();

    analysing = true;
    const started = performance.now();

    const activeWorker = ensureWorker();
    activeWorker.onmessage = (event) => {
        const data = event.data;
        switch (data.type) {
            case 'STATUS':
                setProgress(0, 'loading model');
                debugInfo(data.message);
                break;

            case 'READY':
                debugInfo(`analysing on ${data.backend}...`);
                break;

            case 'PROGRESS': {
                const fraction = data.done / data.total;
                const elapsed = (performance.now() - started) / 1000;
                setProgress(fraction, `${Math.round(100 * fraction)}% (${elapsed.toFixed(0)}s)`);
                break;
            }

            case 'RESULT':
                analysing = false;
                setLoading(false);
                setProgress(1, 'done');
                debugInfo(`analysed on ${data.backend} in ${data.timing.total.toFixed(1)} s `
                    + `(${data.timing.realTimeFactor.toFixed(2)}x real-time)`);
                session = {
                    source,
                    frames: data.frames,
                    audioSeconds: data.audioSeconds,
                    // The salience map is fixed, so the detections are made once.
                    peaks: extractPeaks(new Float32Array(data.salience), data.frames, {
                        threshold: DEFAULT_THRESHOLD,
                        refine: DEFAULT_REFINE,
                        referenceA4: REFERENCE_A4,
                    }),
                };
                // Exposed so the analysis can be inspected from the console or an automated browser
                // run. Read-only by convention.
                window.__session = session;
                showRecording(session);
                break;

            case 'CANCELLED':
                analysing = false;
                setLoading(false);
                setProgress(0, 'cancelled');
                setMessage(HINT);
                debugInfo('analysis cancelled');
                source.dispose();
                break;

            case 'ERROR':
                analysing = false;
                setLoading(false);
                setProgress(0, 'failed');
                debugInfo('analysis failed');
                alertUser(`Analysis failed: ${data.message}`);
                console.error(data.stack);
                break;

            default:
                console.warn('unexpected message from worker', data);
        }
    };

    // The sample buffer is transferred, not copied: it can be tens of megabytes.
    const samples = source.samples;
    activeWorker.postMessage(
        { type: 'ANALYSE', samples: samples.buffer },
        [samples.buffer],
    );
    // The buffer is detached by the transfer, so the session keeps only what it still needs.
    source.samples = new Float32Array(0);
}

/** Point the charts at a new recording (a session), or at none (null). */
function showRecording(newSession) {
    axis.setRecording(newSession?.audioSeconds ?? 0, newSession?.frames ?? 0);
    if (!newSession) {
        ensembleChart.setData(null);
        pitchChart.setData(null);
        showPlayhead();
        return;
    }
    updateEnsemble();
}

/**
 * Run pitch tracking and the ensemble tracker over the whole recording and show the result.
 *
 * Both are fed frame by frame exactly as they would be live (see worker/ensemble-pipeline.js), so
 * the curves at any moment only depend on the audio before it, and a full re-run is cheap enough to
 * repeat whenever the keys change. Key changes are traced back as they are found, and only the
 * corrected values are kept.
 */
function updateEnsemble() {
    if (!session) { return; }
    const { peaks, frames } = session;
    const key = elements.key.value;
    const keys = key === 'none' ? []
        : selectedOtherKeys();
    const result = trackEnsemble(peaks, frames, { key, keys, smoothness: readSmoothness() });
    session.ensemble = {
        time: result.time, keyDrift: result.keyDrift, spread: result.spread,
        keyName: result.keyName,
        // The key is only worth showing beside the cursor when the song can change key.
        multiKey: keys.length > 0,
    };
    session.pitches = buildPitchData(result.samples, session.ensemble, key, frames);
    ensembleChart.setData(session.ensemble);
    pitchChart.setData(session.pitches);
    showPlayhead();
}

/** The smoothness in seconds, from the slider (which snaps to its steps), shown beside it. */
function readSmoothness() {
    const seconds = clamp(Number(elements.smoothness.value) || KEY_FIT_SMOOTHNESS_DEFAULT,
        KEY_FIT_SMOOTHNESS_MIN, KEY_FIT_SMOOTHNESS_MAX);
    elements.smoothnessValue.textContent = `${seconds.toFixed(1)} s`;
    return seconds;
}

/**
 * Reset the keys -- starting key 'none', no other keys -- and show the starting-key menu unfolded,
 * so the right keys are picked for every new recording: the drift is measured against them. A native
 * dropdown cannot be opened from script without a fresh click (showPicker() is refused once the
 * user's activation has expired), so the menu is shown as an open list instead, and folds back once
 * a key is chosen.
 */
function askForKey() {
    elements.key.value = 'none';
    for (const box of otherKeyBoxes) { box.checked = false; }
    updateOtherKeys();
    hideOtherKeys();
    elements.key.size = KEY_SIGNATURES.length;
    elements.key.classList.add('choosing');
    elements.key.focus();
}

function foldKey() {
    if (!elements.key.classList.contains('choosing')) { return; }
    elements.key.removeAttribute('size');
    elements.key.classList.remove('choosing');
}

/**
 * Other keys only mean something with a starting key: with 'none' every semitone is a scale note
 * already. The starting key itself is not offered again.
 */
function updateOtherKeys() {
    const key = elements.key.value;
    elements.otherKeysButton.disabled = key === 'none';
    for (const box of otherKeyBoxes) {
        box.disabled = box.value === key;
        if (box.disabled) { box.checked = false; }
    }
    const keys = selectedOtherKeys();
    elements.otherKeysButton.textContent = keys.length > 0 ? keys.join(', ') : 'none';
    if (key === 'none') { hideOtherKeys(); }
}

function selectedOtherKeys() {
    return otherKeyBoxes.filter((box) => box.checked).map((box) => box.value);
}

/** Fold the other keys' menu. */
function hideOtherKeys() {
    self.bootstrap?.Dropdown.getInstance(elements.otherKeysButton)?.hide();
}

/** The player's speed is the slider's, shown beside it; each new recording starts at 1\u00d7. */
function applyPlaybackRate() {
    const rate = clamp(Number(elements.speed.value) || 1, PLAYBACK_RATE_MIN, PLAYBACK_RATE_MAX);
    elements.speedValue.textContent = `${rate.toFixed(2)}\u00d7`;
    elements.audio.defaultPlaybackRate = rate;
    elements.audio.playbackRate = rate;
}

/**
 * Move the playhead and update the readouts to the latest fit at or before it -- what a live
 * display would be showing at that moment.
 */
function showPlayhead() {
    axis.setPlayhead(elements.audio.currentTime || 0);
    const ensemble = session?.ensemble;
    const index = ensemble ? latestIndex(ensemble.time, axis.playhead + 1e-9) : -1;
    elements.driftNow.textContent = formatCents(index >= 0 ? ensemble.keyDrift[index] : NaN, true);
    elements.spreadNow.textContent = formatCents(index >= 0 ? ensemble.spread[index] : NaN, false);
    elements.keyNow.textContent = index >= 0 ? ensemble.keyName[index] : '\u2013';
    showTransport();
}

/** The position slider and times follow the audio, except while the slider is being dragged. */
let draggingProgress = false;
function showTransport() {
    const duration = Number.isFinite(elements.audio.duration) ? elements.audio.duration : 0;
    elements.progress.max = duration;
    elements.totalTime.textContent = duration > 0 ? formatClock(duration) : '--:--';
    if (draggingProgress) { return; }
    const position = elements.audio.currentTime || 0;
    elements.progress.value = position;
    elements.currentTime.textContent = duration > 0 ? formatClock(position) : '--:--';
}

function formatClock(seconds) {
    const minutes = Math.floor(seconds / 60);
    const rest = Math.floor(seconds % 60);
    return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

function togglePlayback() {
    if (elements.audio.paused) {
        elements.audio.play().catch((error) => {
            // A play() that was interrupted by a new load or a pause is not a failure.
            if (error.name !== 'AbortError') { console.warn('playback failed:', error); }
        });
    } else {
        elements.audio.pause();
    }
}

/** Follow the playhead smoothly while playing; timeupdate alone fires only a few times a second. */
function followPlayback() {
    showPlayhead();
    if (!elements.audio.paused) { requestAnimationFrame(followPlayback); }
}

function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
}

function formatDuration(seconds) {
    const minutes = Math.floor(seconds / 60);
    const rest = seconds - 60 * minutes;
    return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

// --- microphone and devices -----------------------------------------------------------------

const meter = new LevelMeter(elements.meter);
let microphone = null;
let opening = false;
let meterFrame = 0;

/** The microphone and speaker menus. Names only appear once the user has granted microphone access. */
async function refreshDevices() {
    const { inputs, outputs } = await listDevices();
    fillDeviceMenu(elements.inputDevice, inputs, 'Microphone');
    fillDeviceMenu(elements.outputDevice, outputs, 'Speaker');
}

function fillDeviceMenu(menu, devices, fallbackName) {
    const chosen = menu.value;
    menu.replaceChildren(new Option('Default', ''));
    devices.forEach((device, index) => {
        menu.appendChild(new Option(device.label || `${fallbackName} ${index + 1}`, device.deviceId));
    });
    // A device that has gone away leaves the menu on the default.
    menu.value = devices.some((device) => device.deviceId === chosen) ? chosen : '';
}

function showInputFormat() {
    if (!microphone) { elements.inputFormat.textContent = ''; return; }
    const channels = microphone.channels === 2 ? 'stereo' : 'mono';
    const { deviceRate, contextRate } = microphone;
    elements.inputFormat.textContent = deviceRate && deviceRate !== contextRate
        ? `${deviceRate} Hz (context ${contextRate} Hz) \u00b7 ${channels}`
        : `${deviceRate ?? contextRate} Hz \u00b7 ${channels}`;
}

function drawMeter() {
    if (!microphone) { return; }
    meter.update(microphone.readPeaks());
    meterFrame = requestAnimationFrame(drawMeter);
}

/** Open the microphone and start the level meter. Must run from the click that asked for it. */
async function startLive() {
    if (microphone || opening || analysing || decoding) { return; }
    opening = true;
    elements.micToggle.disabled = true;
    const candidate = new Microphone();
    try {
        await candidate.open(elements.inputDevice.value);
    } catch (error) {
        opening = false;
        elements.micToggle.disabled = false;
        alertUser(microphoneError(error));
        return;
    }
    opening = false;
    elements.micToggle.disabled = false;
    microphone = candidate;
    microphone.onLost = (reason) => {
        stopLive();
        alertUser(`Live monitoring stopped: ${reason}.`, 'warning');
    };

    // The playback is unavailable while the microphone is open, and would feed back into it.
    elements.audio.pause();
    elements.player.classList.add('inactive');
    elements.micToggle.innerHTML = getMicSvg(ICON_SIZE_PX);
    elements.micToggle.setAttribute('aria-pressed', 'true');
    meter.setChannels(microphone.channels);
    meter.resetMaxima();
    showInputFormat();
    debugInfo(`microphone open: ${elements.inputFormat.textContent}`);
    drawMeter();
    // Device names are only available now that access has been granted.
    refreshDevices();
}

/** Close the microphone. The meter keeps its maxima until the next session. */
function stopLive() {
    if (!microphone) { return; }
    cancelAnimationFrame(meterFrame);
    microphone.onLost = null;
    microphone.close();
    microphone = null;
    meter.clearLevels();
    elements.player.classList.remove('inactive');
    elements.micToggle.innerHTML = getEmptyMicSvg(ICON_SIZE_PX);
    elements.micToggle.setAttribute('aria-pressed', 'false');
    showInputFormat();
}

function microphoneError(error) {
    switch (error.name) {
        case 'NotAllowedError': return 'Microphone access was refused. Allow it in the browser settings.';
        case 'NotFoundError': return 'No microphone was found.';
        case 'OverconstrainedError': return 'The chosen microphone is not available.';
        case 'NotReadableError': return 'The microphone is in use by another application.';
        default: return `Could not open the microphone: ${error.message || error.name}`;
    }
}

elements.micToggle.addEventListener('click', () => {
    if (microphone) { stopLive(); } else { startLive(); }
});

// A different microphone takes effect immediately in a live session.
elements.inputDevice.addEventListener('change', () => {
    if (!microphone) { return; }
    stopLive();
    startLive();
});

// Output device: Safari has no setSinkId, so the menu stays hidden there.
if (typeof HTMLMediaElement.prototype.setSinkId === 'function') {
    elements.outputSetting.classList.remove('d-none');
    elements.outputDevice.addEventListener('change', async () => {
        try {
            await elements.audio.setSinkId(elements.outputDevice.value);
        } catch (error) {
            elements.outputDevice.value = '';
            elements.audio.setSinkId('').catch(() => {});
            alertUser(`Could not use that output device: ${error.message || error.name}`);
        }
    });
}

navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
refreshDevices();

// --- wiring ---------------------------------------------------------------------------------

elements.input.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) { analyse(file); }
    // Clear the value so choosing the same file again still fires a change event.
    event.target.value = '';
});

elements.cancel.addEventListener('click', () => {
    if (analysing && worker) {
        worker.postMessage({ type: 'CANCEL' });
        elements.progressLabel.textContent = 'cancelling';
    } else if (decoding) {
        cancelDecoding = true;
        elements.progressLabel.textContent = 'cancelling';
    }
});

// The keys only feed the trackers, so peak picking is not repeated for them.
elements.key.addEventListener('change', () => {
    foldKey();
    updateOtherKeys();
    updateEnsemble();
});
elements.otherKeys.addEventListener('change', () => {
    updateOtherKeys();
    updateEnsemble();
});
elements.speed.addEventListener('input', applyPlaybackRate);
applyPlaybackRate();
// Like the keys, the smoothness only feeds the trackers.
elements.smoothness.addEventListener('input', readSmoothness);
elements.smoothness.addEventListener('change', updateEnsemble);
readSmoothness();
// Clicking the already selected entry fires no change event, but is still a choice: 'none' may be
// the right key.
elements.key.addEventListener('click', foldKey);

elements.zoom.max = FISHEYE_MAGNIFICATION_MAX;
function applyZoom() {
    const magnification = clamp(Number(elements.zoom.value) || 1, 1, FISHEYE_MAGNIFICATION_MAX);
    elements.zoomValue.textContent = `${magnification.toFixed(1)}\u00d7`;
    axis.setZoom(magnification);
}
elements.zoom.addEventListener('input', applyZoom);
applyZoom();

elements.pause.addEventListener('click', togglePlayback);
// The icon follows what the audio is doing, not the click, so it is right however playback starts or stops.
elements.audio.addEventListener('play', () => { elements.pauseLabel.innerHTML = getPauseSvg(ICON_SIZE_PX); });
for (const type of ['pause', 'ended', 'emptied']) {
    elements.audio.addEventListener(type, () => { elements.pauseLabel.innerHTML = getPlaySvg(ICON_SIZE_PX); });
}
elements.audio.addEventListener('ended', () => {
    elements.audio.currentTime = 0;
    showPlayhead();
});
// Dragging only moves the readout; the audio seeks when the slider is released.
elements.progress.addEventListener('input', () => {
    draggingProgress = true;
    elements.currentTime.textContent = formatClock(Number(elements.progress.value));
});
elements.progress.addEventListener('change', () => {
    draggingProgress = false;
    seek(Number(elements.progress.value));
});
elements.audio.addEventListener('play', followPlayback);
// A cursor left behind by a finger would hold the zoom away from the playhead.
elements.audio.addEventListener('play', () => axis.clearHeldCursor());
for (const type of ['timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) {
    elements.audio.addEventListener(type, showPlayhead);
}

// --- updates --------------------------------------------------------------------------------
// The same method as the choir practice app. A new service worker installs in the background and
// waits; the page then shows a banner, and when that is dismissed (or the app is restarted) the
// worker is told to take over. It deletes the old cache, and the page reloads.

function promptForUpdate(waitingWorker) {
    if (document.getElementById('update')) { return; }
    alertUser(
        'A new update of the app is available. When you dismiss this message or restart the app, '
        + 'the update is installed.',
        'warning', 'update',
        () => {
            alertUser('Update installing... When the installation has finished, the app will be '
                + 'reloaded automatically.', 'warning', 'update');
            waitingWorker.postMessage({ type: 'skipWaiting' });
        },
    );
}

// A new worker can already be installing when the page registers (iOS checks on navigation), so
// "updatefound" would be missed: look at the installing and waiting slots at startup and whenever
// the app becomes visible again, as well as listening for the event.
const watchedWorkers = new WeakSet();

function watchInstallingWorker(registration, installing) {
    if (watchedWorkers.has(installing)) { return; }
    watchedWorkers.add(installing);
    installing.addEventListener('statechange', () => {
        // registration.active tells an update from the very first install.
        if (installing.state === 'installed' && registration.active) { promptForUpdate(installing); }
    });
}

function checkForUpdatedWorker(registration) {
    if (!registration.active) { return; }
    if (registration.waiting) {
        promptForUpdate(registration.waiting);
    } else if (registration.installing) {
        watchInstallingWorker(registration, registration.installing);
    }
}

let reloadingForUpdate = false;
function reloadForUpdate() {
    // 'controllerchange' and the worker's 'activated' message can both arrive.
    if (reloadingForUpdate) { return; }
    reloadingForUpdate = true;
    window.location.reload();
}

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./service-worker.js').then((registration) => {
        checkForUpdatedWorker(registration);
        registration.addEventListener('updatefound', () => {
            if (registration.installing) { watchInstallingWorker(registration, registration.installing); }
        });
        registration.update();
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                registration.update();
                checkForUpdatedWorker(registration);
            }
        });
    }, (error) => console.warn('service worker registration failed:', error));

    navigator.serviceWorker.addEventListener('controllerchange', reloadForUpdate);
    // controllerchange is unreliable on iOS, so the worker also says when it has taken over.
    navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'activated') { reloadForUpdate(); }
    });
}

console.log(`Choir Pitch Monitor ${VERSION}: ${N_BINS} salience bins, `
    + `${CENTS_PER_BIN} cents per bin, ${FRAME_RATE.toFixed(2)} frames/s`);
