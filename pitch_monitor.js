// App shell: load a recording or listen to the microphone, run the analysis worker, find pitch
// tracks, and show the ensemble's drift, spread and key and the pitches of the tracks.
//
// A microphone session is either live (analysed, nothing kept) or a take (analysed and written to
// disk, to be played back and downloaded as FLAC); see the states below. A take can be played and
// downloaded raw, with its loudest peak raised to -2 dBFS, or raised further with the claps turned
// down (the loudness switches; worker/take-gain.js).
//
// Everything after the worker's salience map is causal and fed frame by frame (worker/pitch-tracker.js
// and worker/ensemble.js, run by worker/ensemble-pipeline.js), so a recording is reviewed with
// exactly the numbers a live run would have shown at each moment.

import { AudioSource } from './js/audio-source.js';
import {
    getFileOpenSvg, getPlaySvg, getPauseSvg, getRecordSvg, getStopSvg, getMicSvg, getEmptyMicSvg,
    getDownloadSvg,
    getInstructionsSvg, getExpandSvg, getShrinkSvg,
} from './js/icons.js';
import { Microphone, listDevices } from './js/microphone.js';
import { loadSettings, storeSetting } from './js/settings.js';
import { LiveSession } from './js/live-session.js';
import {
    Take, openTakeFile, removeStaleTakeFiles, TAKE_WAV, flacFileName, playbackFileName,
} from './js/take-recorder.js';
import { LevelMeter } from './js/level-meter.js';
import { keepScreenOn } from './js/wake-lock.js';
import { defaultTakeName, cleanFileName } from './js/file-name.js';
import { extractPeaks } from './worker/notes.js';
import { KEY_SIGNATURES } from './worker/ensemble.js';
import { trackEnsemble } from './worker/ensemble-pipeline.js';
import { TimeAxis } from './js/time-axis.js';
import { latestIndex, formatCents, formatTimeShort, traceColor } from './js/time-chart.js';
import { watchMiniMode } from './js/mini-mode.js';
import { MiniStrip } from './js/mini-strip.js';
import { EnsembleChart } from './js/ensemble-chart.js';
import { PitchChart } from './js/pitch-chart.js';
import { buildPitchData } from './js/pitch-data.js';
import {
    SAMPLE_RATE, FRAME_RATE, FRAME_DURATION, CENTS_PER_BIN, N_BINS, REFERENCE_A4, LIVE_CHART_REFRESH_MS,
    DEFAULT_THRESHOLD, DEFAULT_REFINE, FISHEYE_MAGNIFICATION_MAX,
    KEY_FIT_SMOOTHNESS_MIN, KEY_FIT_SMOOTHNESS_MAX, KEY_FIT_SMOOTHNESS_STEP,
    KEY_FIT_SMOOTHNESS_DEFAULT, PLAYBACK_RATE_MIN, PLAYBACK_RATE_MAX, PLAYBACK_RATE_STEP,
    DRIFT_YELLOW, DRIFT_RED, SPREAD_YELLOW, SPREAD_RED,
} from './constants.js';

// Set by version.js, which the page loads before this module; it also names the service worker's cache.
const VERSION = self.APP_VERSION;

// The minimised view on show: 'h' (a strip along the top), 'v' (turned, along the left edge), 'c' (the
// large layout, which fills a narrow window), 'z' (that layout zoomed, asked for with the expand
// button) or '' (the page). Set by watchMiniMode near the end of this module; declared here because functions that
// run while the module starts (updateOtherKeys, renderControls) look at it.
let miniMode = '';

const elements = {
    instructions: document.getElementById('instructions'),
    version: document.getElementById('version'),
    alerts: document.getElementById('alertPlaceholder'),
    toasts: document.getElementById('toastContainer'),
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
    loudnessSetting: document.getElementById('loudnessSetting'),
    loudness: document.getElementById('loudness'),
    claps: document.getElementById('claps'),
    gainValue: document.getElementById('gainValue'),
    record: document.getElementById('record'),
    stop: document.getElementById('stop'),
    inputDevice: document.getElementById('inputDevice'),
    inputFormat: document.getElementById('inputFormat'),
    micToggle: document.getElementById('micToggle'),
    download: document.getElementById('download'),
    downloadName: document.getElementById('downloadName'),
    downloadRow: document.getElementById('downloadRow'),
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
    zoomIn: document.getElementById('zoomIn'),
    miniShrink: document.getElementById('miniShrink'),
    miniRecord: document.getElementById('miniRecord'),
    miniDownload: document.getElementById('miniDownload'),
    miniMic: document.getElementById('miniMic'),
    miniKeyBox: document.getElementById('miniKeyBox'),
    miniKeyLabel: document.getElementById('miniKeyLabel'),
    miniKey: document.getElementById('miniKey'),
    miniOtherKeysBox: document.getElementById('miniOtherKeysBox'),
    miniOtherKeysLabel: document.getElementById('miniOtherKeysLabel'),
    miniOtherKeys: document.getElementById('miniOtherKeys'),
    miniOtherKeysButton: document.getElementById('miniOtherKeysButton'),
    miniOtherKeysMenu: document.getElementById('miniOtherKeysMenu'),
    miniStrip: document.getElementById('miniStrip'),
    miniDrift: document.getElementById('miniDrift'),
    miniSpread: document.getElementById('miniSpread'),
    miniTime: document.getElementById('miniTime'),
    miniAlert: document.getElementById('miniAlert'),
};

const ICON_SIZE_PX = 24;
elements.inputLabel.innerHTML = getFileOpenSvg(ICON_SIZE_PX);
elements.pauseLabel.innerHTML = getPlaySvg(ICON_SIZE_PX);
elements.record.innerHTML = getRecordSvg(ICON_SIZE_PX);
elements.stop.innerHTML = getStopSvg(ICON_SIZE_PX);
elements.micToggle.innerHTML = getEmptyMicSvg(ICON_SIZE_PX);
elements.download.innerHTML = getDownloadSvg(ICON_SIZE_PX);
elements.zoomIn.innerHTML = getExpandSvg(ICON_SIZE_PX * 0.75);
elements.miniShrink.innerHTML = getShrinkSvg(ICON_SIZE_PX * 0.75);
elements.miniRecord.innerHTML = getRecordSvg(ICON_SIZE_PX);
elements.miniDownload.innerHTML = getDownloadSvg(ICON_SIZE_PX);
elements.miniMic.innerHTML = getEmptyMicSvg(ICON_SIZE_PX);

elements.instructions.innerHTML = getInstructionsSvg(ICON_SIZE_PX);
elements.version.textContent = VERSION;

for (const key of KEY_SIGNATURES) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = key;
    elements.key.appendChild(option);
    elements.miniKey.appendChild(option.cloneNode(true));
}
elements.key.value = 'none';
// The other keys are a menu of check boxes, so that any number can be ticked.
const otherKeyBoxes = [];
const miniOtherKeyBoxes = [];   // their copies in the strip's menu, in the same order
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
    // The same choice in the strip: a native menu where the system has one for several entries
    // (iPadOS, iOS), else a copy of this menu (see the minimised view below).
    elements.miniOtherKeys.appendChild(new Option(key, key));
    const miniItem = item.cloneNode(true);
    elements.miniOtherKeysMenu.appendChild(miniItem);
    miniOtherKeyBoxes.push(miniItem.querySelector('input'));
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
    // The live edge is the only place to look while the microphone is being analysed.
    if (state === 'live' || state === 'recording') { return; }
    restingPlayhead = null;
    elements.audio.currentTime = seconds;
    showPlayhead();
};
const ensembleChart = new EnsembleChart(elements.chart, elements.chartTooltip, axis, seek);
const pitchChart = new PitchChart(elements.pitchChart, elements.pitchTooltip, axis, seek);
// The layouts with large values and lines over the bands.
const isLargeLayout = () => miniMode === 'c' || miniMode === 'z';
// The line in the zoomed view: 3 mm on a 13" screen 162 mm high, about 2.6 arc minutes from 4 m.
const ZOOMED_LINE_SCREEN_FRACTION = 0.0185;
const miniStrip = new MiniStrip(elements.miniStrip, axis, seek, () => ({
    turned: miniMode === 'v',
    // In the large layout the spread's value stands between the bands.
    gap: isLargeLayout() ? elements.miniSpread.parentElement.offsetHeight : 3,
    lines: isLargeLayout(),
    lineWidth: miniMode === 'z'
        ? ZOOMED_LINE_SCREEN_FRACTION * parseFloat(document.documentElement.style.getPropertyValue('--screen-height'))
        : undefined,
}));

/** Everything about the recording currently loaded. Null until one is analysed. */
let session = null;

// What the microphone part of the page is doing:
//   idle       nothing; a loaded file, or a finished live session, may be on show
//   live       the microphone is open and analysed; nothing is kept
//   recording  the same, and written to disk as a take
//   paused     a take is on hold: the microphone stays open but its audio is dropped, and what has
//              been recorded so far can be played
//   stopped    a take is finished; it can be played and downloaded
let state = 'idle';
/** The running LiveSession (live, recording, paused), else null. */
let live = null;
/** The take on disk (paused, stopped), else null. */
let take = null;
let microphone = null;
// Where the playhead rests after a take or a live session is stopped: at its end, where the charts
// were looking, rather than back at the start. A take's audio cannot be positioned until its metadata
// has loaded, and a live session has no audio at all, so the playhead is held here until then (or
// until a seek). Null when the playhead follows the audio.
let restingPlayhead = null;
let changing = false;           // a transition between states is under way
let flacBusy = false;           // a FLAC file is being made
let rendering = null;           // the worker making a copy to play, while it does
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
    if (miniMode && variant !== 'info') { noteMiniAlert(message, variant); }
}

/**
 * While a recording is being loaded (decoded and analysed) the Load button gives way to Cancel, in
 * the same place; either way only one of the two is shown.
 */
function setLoading(loading) {
    elements.inputLabel.classList.toggle('d-none', loading);
    elements.cancel.classList.toggle('d-none', !loading);
    renderControls();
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

/** Debug: the audio lost on the way in and filled with silence, so far in this session. */
function debugGaps(session) {
    if (!DEBUG || !session) { return; }
    if (microphone?.source === 'worklet') {
        debugInfo('gaps: not detectable with the worklet');
        return;
    }
    const { count, frames } = session.gaps;
    const total = count ? ` (${((frames / session.rate) * 1000).toFixed(1)} ms in all)` : '';
    debugInfo(`gaps filled with silence: ${count}${total}`);
}

/** Debug: the levels a take was measured at while it was recorded, and the gains they give. */
function debugLevels(current) {
    if (!DEBUG || !current) { return; }
    const db = (value) => (value > 0 ? `${(20 * Math.log10(value)).toFixed(1)} dBFS` : 'none');
    const gain = (mode) => `${(20 * Math.log10(current.gain(mode))).toFixed(1)} dB`;
    debugInfo(`levels: peak ${db(current.levels.peak)}, voice ${db(current.levels.voice)}; `
        + `gain ${gain('loudness')}, with claps turned down ${gain('claps')}`);
}

/** Start the panel afresh for a new recording. */
function clearDebugInfo() {
    debugLines.length = 0;
    document.getElementById('debugPanel')?.remove();
}

async function analyse(file) {
    if (analysing || decoding || changing || state === 'recording' || state === 'paused') { return; }
    if (!(await confirmReplaceTake())) { return; }
    // The question took time: another action may have started in the meantime.
    if (analysing || decoding || changing || state === 'recording' || state === 'paused') { return; }
    leaveMicrophone();

    if (session) {
        session.source?.dispose();
        session = null;
    }
    restingPlayhead = null;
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
    setMediaTitle(source.info.name);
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
    axis.setFromHead(countsFromHead());
    if (!newSession) {
        ensembleChart.setData(null);
        pitchChart.setData(null);
        miniStrip.setData(null);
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
    if (live) {
        // Still being recorded: track again from the peaks so far, and carry on from there.
        live.rebuild();
        refreshLive();
        return;
    }
    const { peaks, frames } = session;
    applyEnsemble(trackEnsemble(peaks, frames, trackerOptions()));
}

/** The settings of the ensemble trackers: the starting key, the other keys and the smoothness. */
function trackerOptions() {
    const key = elements.key.value;
    return {
        key,
        keys: key === 'none' ? [] : selectedOtherKeys(),
        smoothness: readSmoothness(),
    };
}

/** Show a result of the trackers (from trackEnsemble or a live snapshot). */
function applyEnsemble(result) {
    const { key, keys } = trackerOptions();
    session.ensemble = {
        time: result.time, keyDrift: result.keyDrift, spread: result.spread,
        keyName: result.keyName,
        // The key is only worth showing beside the cursor when the song can change key.
        multiKey: keys.length > 0,
    };
    session.pitches = buildPitchData(result.samples, session.ensemble, key, session.frames);
    ensembleChart.setData(session.ensemble);
    pitchChart.setData(session.pitches);
    miniStrip.setData(session.ensemble);
    showPlayhead();
    renderMiniValues();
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
    renderMiniControls();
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
    // While the microphone is analysed the playhead is the live edge, the newest frame.
    const liveEdge = state === 'live' || state === 'recording';
    axis.setPlayhead(liveEdge ? (session?.audioSeconds ?? 0)
        : (restingPlayhead ?? (elements.audio.currentTime || 0)));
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
let meterFrame = 0;

// The devices stored at the last visit that have yet to be chosen in their menus. Until the user has
// granted microphone access the browser may not say which devices there are.
const storedDevices = { inputDevice: '', outputDevice: '' };

/** The microphone and speaker menus. Names only appear once the user has granted microphone access. */
async function refreshDevices() {
    const { inputs, outputs } = await listDevices();
    fillDeviceMenu(elements.inputDevice, inputs, 'Microphone');
    fillDeviceMenu(elements.outputDevice, outputs, 'Speaker');
    chooseStoredDevice('inputDevice', inputs);
    chooseStoredDevice('outputDevice', outputs);
}

/**
 * Choose the stored device once the devices can be told apart. One that is not among them then is
 * given up, and the menu stays on the default.
 */
function chooseStoredDevice(key, devices) {
    const id = storedDevices[key];
    if (!id || !devices.some((device) => device.deviceId)) { return; }
    storedDevices[key] = '';
    if (!devices.some((device) => device.deviceId === id)) { return; }
    elements[key].value = id;
    if (key === 'outputDevice') { useOutputDevice(); }
}

/** Play on the output device of the menu; back to the default if it cannot be used. */
async function useOutputDevice() {
    if (typeof elements.audio.setSinkId !== 'function') { return true; }
    try {
        await elements.audio.setSinkId(elements.outputDevice.value);
        return true;
    } catch (error) {
        elements.outputDevice.value = '';
        elements.audio.setSinkId('').catch(() => {});
        alertUser(`Could not use that output device: ${error.message || error.name}`);
        return false;
    }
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

function describeFormat(rate, channels, deviceRate = null) {
    const layout = channels === 2 ? 'stereo' : 'mono';
    return deviceRate && deviceRate !== rate
        ? `${deviceRate} Hz (context ${rate} Hz) · ${layout}`
        : `${rate} Hz · ${layout}`;
}

function microphoneError(error) {
    switch (error.name) {
        case 'NotAllowedError': return 'Microphone access was refused. Allow it in the browser settings.';
        case 'NotFoundError': return 'No microphone was found.';
        case 'OverconstrainedError': return 'The chosen microphone is not available.';
        case 'NotReadableError': return 'The microphone is in use by another application.';
        case 'CaptureUnsupportedError': return 'Recording from a microphone needs Chrome, Edge or Safari.';
        default: return `Could not open the microphone: ${error.message || error.name}`;
    }
}

// --- the meter ------------------------------------------------------------------------------

function drawMeter() {
    if (!microphone) { return; }
    meter.update(microphone.readPeaks());
    meterFrame = requestAnimationFrame(drawMeter);
}

/** Monitoring on: the levels follow the microphone, and the maxima start again. */
function startMeter() {
    cancelAnimationFrame(meterFrame);
    meter.setChannels(microphone.channels);
    meter.resetMaxima();
    drawMeter();
}

/** Monitoring off: the levels drop to nothing; the maxima stay. */
function stopMeter() {
    cancelAnimationFrame(meterFrame);
    meter.clearLevels();
}

// --- the microphone -------------------------------------------------------------------------

/**
 * Open the microphone, unless it is open. Must run from the click that asked for it.
 * @returns {Promise<boolean>} whether it is open
 */
async function openMicrophone() {
    if (microphone) { return true; }
    const candidate = new Microphone();
    try {
        // A stored microphone that the menu does not show yet may be gone: then the default is used.
        const chosen = elements.inputDevice.value;
        await candidate.open(chosen || storedDevices.inputDevice, { optional: !chosen });
    } catch (error) {
        debugInfo(`microphone not opened: ${error.name}: ${error.message}`);
        alertUser(microphoneError(error));
        return false;
    }
    microphone = candidate;
    microphone.onLost = (reason) => {
        alertUser(`The microphone stopped: ${reason}.`, 'warning');
        // What has been recorded so far is kept.
        guarded(async () => {
            if (state === 'live') { await stopLiveSession(); }
            else if (live) { await stopRecording(); }
            else { closeMicrophone(); }
        });
    };
    elements.inputFormat.textContent = describeFormat(microphone.rate, microphone.channels, microphone.deviceRate);
    debugInfo(`microphone open (${microphone.source}): ${elements.inputFormat.textContent}`);
    if (microphone.trackRefused) { debugInfo(`track not used: ${microphone.trackRefused}`); }
    // Device names are only available now that access has been granted.
    refreshDevices();
    return true;
}

function closeMicrophone() {
    if (!microphone) { return; }
    stopMeter();
    microphone.onLost = null;
    microphone.close();
    microphone = null;
}

// --- states ---------------------------------------------------------------------------------

/**
 * Whether times at the cursor count back from the head: while the microphone is analysed, and after a
 * live session, which has no recording. A take (paused or finished) and a file count from their start.
 */
function countsFromHead() {
    return state === 'live' || state === 'recording'
        || (state === 'idle' && session !== null && session.source === null);
}

function setState(next) {
    state = next;
    // While audio is being taken in, the charts show the newest two minutes; otherwise the playhead's.
    axis.setLive(next === 'live' || next === 'recording');
    axis.setFromHead(countsFromHead());
    // The screen stays on while the microphone is in use (a locked phone stops the microphone).
    keepScreenOn(next === 'live' || next === 'recording');
    renderControls();
}

/** Run a transition; clicks that come while it is under way are ignored. */
async function guarded(action) {
    if (changing) { return; }
    changing = true;
    renderControls();
    try {
        await action();
    } catch (error) {
        console.error(error);
        alertUser(error.message || String(error));
    } finally {
        changing = false;
        renderControls();
    }
}

/** Enable, show and label the controls for the state. */
function renderControls() {
    const recording = state === 'recording';
    const paused = state === 'paused';
    const busy = changing || analysing || decoding;

    elements.record.innerHTML = recording ? getPauseSvg(ICON_SIZE_PX) : getRecordSvg(ICON_SIZE_PX);
    const recordLabel = recording ? 'Pause recording' : paused ? 'Resume recording' : 'Record';
    elements.record.title = recording || paused ? recordLabel : `${recordLabel} (R)`;
    elements.stop.title = 'Stop (R)';
    elements.record.setAttribute('aria-label', recordLabel);
    elements.record.disabled = busy;
    elements.stop.disabled = busy || !(recording || paused);

    elements.micToggle.innerHTML = state === 'live' ? getMicSvg(ICON_SIZE_PX) : getEmptyMicSvg(ICON_SIZE_PX);
    elements.micToggle.setAttribute('aria-pressed', String(state === 'live'));
    elements.micToggle.disabled = busy || recording || paused;

    // The microphone of a take stays the same until it is finished.
    elements.inputDevice.disabled = recording || paused;
    elements.input.disabled = recording || paused;
    elements.inputLabel.classList.toggle('inactive', recording || paused);

    // The player is unavailable while audio is being taken in: it would feed back into the microphone.
    elements.player.classList.toggle('inactive', state === 'live' || recording);

    elements.downloadRow.classList.toggle('d-none', state !== 'stopped' || !take);
    elements.download.disabled = flacBusy || busy;
    renderMiniControls();

    // The loudness belongs to a take (paused or finished). The download reads the switches as it
    // starts, so they wait for it.
    elements.loudnessSetting.classList.toggle('d-none', !take || !(paused || state === 'stopped'));
    elements.loudness.disabled = flacBusy || changing;
    elements.claps.disabled = flacBusy || changing;
}

let replaceToast = null;         // the toast asking about replacing a take, while it is on show

/**
 * Ask in a toast whether to replace the finished take that was never downloaded. Resolves true when
 * Replace is chosen; closing the toast or choosing Cancel resolves false. The toast stays until it is
 * answered. Only one is shown at a time: a second question is answered "no" at once.
 * @returns {Promise<boolean>}
 */
function askReplaceTake() {
    if (replaceToast) { return Promise.resolve(false); }
    return new Promise((resolve) => {
        const element = document.createElement('div');
        element.className = 'toast align-items-center';
        element.setAttribute('role', 'alert');
        element.setAttribute('aria-live', 'assertive');
        element.setAttribute('aria-atomic', 'true');
        const row = document.createElement('div');
        row.className = 'd-flex';
        const body = document.createElement('div');
        body.className = 'toast-body';
        const text = document.createElement('div');
        text.textContent = 'The recording has not been downloaded. Replace it?';
        const buttons = document.createElement('div');
        buttons.className = 'mt-2 pt-2 border-top';
        const replace = document.createElement('button');
        replace.type = 'button';
        replace.className = 'btn btn-primary btn-sm me-2';
        replace.textContent = 'Replace';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn-secondary btn-sm';
        cancel.textContent = 'Cancel';
        buttons.append(replace, cancel);
        body.append(text, buttons);
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'btn-close me-2 m-auto';
        close.setAttribute('data-bs-dismiss', 'toast');
        close.setAttribute('aria-label', 'Cancel');
        row.append(body, close);
        element.appendChild(row);
        elements.toasts.appendChild(element);

        const toast = new bootstrap.Toast(element, { autohide: false });
        let answer = false;
        replaceToast = toast;
        replace.addEventListener('click', () => { answer = true; toast.hide(); });
        cancel.addEventListener('click', () => toast.hide());
        element.addEventListener('hidden.bs.toast', () => {
            replaceToast = null;
            toast.dispose();
            element.remove();
            resolve(answer);
        });
        toast.show();
        replace.focus();
    });
}

/** A finished take that was never downloaded is not thrown away without asking. */
async function confirmReplaceTake() {
    if (!take || take.downloaded) { return true; }
    // The strip has no room for the toast; the system's dialog has.
    if (miniMode) { return window.confirm('The recording has not been downloaded. Replace it?'); }
    return askReplaceTake();
}

/** Leave the microphone and any take, for a file to be loaded. */
function leaveMicrophone() {
    live?.abort();
    live = null;
    closeMicrophone();
    cancelRendering();
    take?.dispose();
    take = null;
    elements.inputFormat.textContent = '';
    setState('idle');
}

/**
 * Start a new session (live or a take), replacing everything on show, on the open microphone.
 * @param {boolean} record
 */
async function beginSession(record, keyAsked = false) {
    live?.abort();
    live = null;
    // The files of the last take have to be gone before a new one is started.
    cancelRendering();
    await take?.dispose();
    take = null;
    session?.source?.dispose();
    session = null;
    restingPlayhead = null;
    elements.audio.pause();
    elements.audio.removeAttribute('src');
    setMediaTitle(null);
    elements.audio.load();
    elements.player.classList.add('d-none');
    showRecording(null);
    clearDebugInfo();
    // The strip's buttons ask for the key straight from the click (see askForKeyFromStrip).
    if (!keyAsked) { askForKey(); }

    session = { source: null, frames: 0, audioSeconds: 0, startedAt: new Date() };
    live = new LiveSession({
        worker: ensureWorker(),
        microphone,
        record,
        options: trackerOptions,
        onUpdate: scheduleLiveRefresh,
        onStatus: (message) => { debugInfo(message); setLiveLabel(message); },
        onError: (message, stack) => {
            alertUser(message);
            if (stack) { console.error(stack); }
        },
    });
    try {
        await live.begin();
    } catch (error) {
        live.abort();
        live = null;
        closeMicrophone();
        setState('idle');
        throw error;
    }
    elements.inputFormat.textContent = describeFormat(microphone.rate, microphone.channels, microphone.deviceRate);
    setMessage(record ? 'Recording' : 'Live');
    startMeter();
    setState(record ? 'recording' : 'live');
    setLiveLabel();
}

// The charts follow the live analysis at a few frames a second at most.
let refreshTimer = null;
let lastRefresh = 0;
let lastRefreshCost = 0;
function scheduleLiveRefresh() {
    if (refreshTimer) { return; }
    // A long take makes each redraw dearer; leave the page at least four times as long as one costs.
    const interval = Math.max(LIVE_CHART_REFRESH_MS, 4 * lastRefreshCost);
    const wait = Math.max(0, interval - (performance.now() - lastRefresh));
    refreshTimer = setTimeout(() => { refreshTimer = null; refreshLive(); }, wait);
}

function refreshLive() {
    if (!live || !session) { return; }
    lastRefresh = performance.now();
    session.frames = live.frames;
    session.audioSeconds = live.frames * FRAME_DURATION;
    axis.extendRecording(session.audioSeconds, session.frames);
    applyEnsemble(live.snapshot());
    lastRefreshCost = performance.now() - lastRefresh;
    setLiveLabel();
}

/** The progress line: what the session is doing and how long it has gone on. */
function setLiveLabel(status = null) {
    if (!session) { return; }
    const verb = state === 'recording' ? 'recording' : state === 'paused' ? 'paused' : 'live';
    // About 3 s of audio waiting means the analysis cannot keep up with this device.
    const behind = live && live.backlog > 260 ? ' - analysis falling behind' : '';
    const text = status && !live?.backend ? status : `${verb} ${formatClock(session.audioSeconds)}${behind}`;
    setProgress(0, text);
}

async function pauseRecording() {
    const { file, frames, levels } = await live.pause();
    stopMeter();
    debugGaps(live);
    take = new Take(file, { rate: live.rate, channels: live.channels, frames, levels });
    debugLevels(take);
    elements.audio.src = take.playbackUrl();
    setMediaTitle(defaultTakeName(session?.startedAt));
    // The playhead stays at the end of what is recorded, where the charts are looking; playing it
    // from there starts again from the beginning.
    elements.audio.addEventListener('loadedmetadata', () => {
        elements.audio.currentTime = elements.audio.duration;
    }, { once: true });
    elements.player.classList.remove('d-none');
    setState('paused');
    setLiveLabel();
    showPlayhead();
    // The raw take plays at once; a louder copy replaces it when it is ready.
    applyLoudness();
}

async function resumeRecording() {
    elements.audio.pause();
    elements.audio.removeAttribute('src');
    setMediaTitle(null);
    elements.audio.load();
    // The copies were made of the take so far: it is about to grow.
    cancelRendering();
    await take?.dropDerived();
    take?.release();
    take = null;
    await live.resume();
    startMeter();
    setState('recording');
    setLiveLabel();
}

/**
 * Finish a session's analysis and file. If that fails (the worker died, the disk is full) the session
 * is dropped, so that the page is not stuck in a state it cannot leave.
 * @returns the result, or null if it failed
 */
async function finishOrGiveUp(finished) {
    try {
        return await finished.finish();
    } catch (error) {
        finished.abort();
        live = null;
        closeMicrophone();
        setState('idle');
        alertUser(`The session could not be finished: ${error.message}`);
        return null;
    }
}

/** End a take (from recording or paused): finish the analysis and the file, and show it all. */
async function stopRecording() {
    stopMeter();
    clearTimeout(refreshTimer);
    refreshTimer = null;
    const finished = live;
    const result = await finishOrGiveUp(finished);
    if (!result) { return; }
    debugGaps(finished);
    closeMicrophone();
    // A paused take's copies were made of less audio: they go once the player has left them.
    cancelRendering();
    const previous = take;
    take?.release();
    live = null;

    take = new Take(result.file, {
        rate: finished.rate, channels: finished.channels, frames: result.recordedFrames, levels: result.levels,
    });
    debugLevels(take);
    session.source = take;
    session.peaks = finished.store.toPeaks();
    session.frames = result.frames;
    session.audioSeconds = take.duration;
    // The playhead stays at the end, as after a pause; playing starts again from the beginning.
    restingPlayhead = take.duration;
    elements.audio.src = take.playbackUrl();
    elements.audio.addEventListener('loadedmetadata', () => {
        if (restingPlayhead === null) { return; }   // sought elsewhere in the meantime
        restingPlayhead = null;
        elements.audio.currentTime = elements.audio.duration;
        showPlayhead();
    }, { once: true });
    await previous?.dropDerived();
    setMediaTitle(defaultTakeName(session.startedAt));
    elements.player.classList.remove('d-none');
    elements.inputFormat.textContent = describeFormat(take.rate, take.channels);
    // The name of the download starts as the time the take was begun, and can be changed.
    elements.downloadName.value = defaultTakeName(session.startedAt);
    setState('stopped');
    // The corrected fits of a key change replace the provisional ones, as for a file.
    showRecording(session);
    setProgress(1, 'done');
    setMessage('Recording');
    applyLoudness();
}

/** End a live session: the analysis of the tail, then the charts stay. */
async function stopLiveSession() {
    stopMeter();
    clearTimeout(refreshTimer);
    refreshTimer = null;
    const finished = live;
    const result = await finishOrGiveUp(finished);
    if (!result) { return; }
    debugGaps(finished);
    closeMicrophone();
    live = null;
    session.peaks = finished.store.toPeaks();
    session.frames = result.frames;
    session.audioSeconds = result.frames * FRAME_DURATION;
    // The playhead stays at the end, where the charts were looking.
    restingPlayhead = session.audioSeconds;
    elements.inputFormat.textContent = '';
    setState('idle');
    showRecording(session);
    setProgress(1, 'done');
    setMessage(HINT);
}

/**
 * Start a live session or a take from a click. The microphone is asked for before the question
 * about replacing a take, because iOS only lets audio start from the click itself.
 */
async function startSession(record) {
    // Taken at once, in the click: whether the strip has already asked for the key.
    const keyAsked = miniKeyAsked;
    miniKeyAsked = false;
    const wasOpen = microphone !== null;
    const opened = openMicrophone();
    // In the strip the question is the system's dialog, which should not meet the microphone's prompt.
    if (miniMode && !(await opened)) { return; }
    if (!(await confirmReplaceTake())) {
        if ((await opened) && !wasOpen) { closeMicrophone(); }
        return;
    }
    if (!(await opened)) { return; }
    await beginSession(record, keyAsked);
}

elements.micToggle.addEventListener('click', () => guarded(async () => {
    if (state === 'live') { await stopLiveSession(); return; }
    await startSession(false);
}));

elements.record.addEventListener('click', () => guarded(async () => {
    if (state === 'recording') { await pauseRecording(); return; }
    if (state === 'paused') { await resumeRecording(); return; }
    await startSession(true);
}));

elements.stop.addEventListener('click', () => guarded(stopRecording));

// A different microphone takes effect at once in a live session, and otherwise on the next start.
elements.inputDevice.addEventListener('change', () => {
    storedDevices.inputDevice = '';
    storeSetting('inputDevice', elements.inputDevice.value);
    if (state !== 'live') { return; }
    guarded(async () => {
        live.abort();
        live = null;
        closeMicrophone();
        if (!(await openMicrophone())) { setState('idle'); return; }
        await beginSession(false);
    });
});

// --- loudness ---------------------------------------------------------------------------------
// Two switches: 'loudness' raises the take so that its loudest peak is at -2 dBFS; 'claps' raises the
// singing further and turns the claps above it down (and needs 'loudness', so it turns it on). The
// raw take is never changed: a 16-bit copy is made for each setting when it is first played, and
// the player is moved to it where it was. The choice is remembered for the next visit.

/** The mode the switches select: 'raw', 'loudness' or 'claps'. */
function loudnessMode() {
    if (elements.claps.checked) { return 'claps'; }
    return elements.loudness.checked ? 'loudness' : 'raw';
}

function showLoudnessMode(mode) {
    elements.claps.checked = mode === 'claps';
    elements.loudness.checked = mode === 'claps' || mode === 'loudness';
}

// A switch used before the stored settings have arrived keeps what the user chose.
let loudnessChosen = false;
function saveLoudness() {
    loudnessChosen = true;
    storeSetting('loudness', loudnessMode());
}

/** The gain applied, beside the switch; nothing while the raw take plays. */
function showGain(mode) {
    if (!take || mode === 'raw') { elements.gainValue.textContent = ''; return; }
    const db = 20 * Math.log10(take.gain(mode));
    elements.gainValue.textContent = `${db >= 0 ? '+' : '\u2212'}${Math.abs(db).toFixed(1)} dB`;
}

/** Stop making a copy, if one is being made. */
function cancelRendering() {
    if (!rendering) { return; }
    rendering.cancel();
    rendering = null;
}

/** Is there room in the origin's storage for this many more bytes? Yes when it cannot be told. */
async function hasRoomFor(bytes) {
    try {
        const { quota, usage } = await navigator.storage.estimate();
        return !quota || quota - (usage ?? 0) > 1.2 * bytes;
    } catch {
        return true;
    }
}

/**
 * Run the take processing worker (ENCODE a FLAC, RENDER a copy to play) for a mode, with its
 * progress on the progress bar. Resolves with the new File; rejects with 'cancelled' when cancelled.
 * @returns {{done:Promise<File>, cancel:()=>void}}
 */
function processTake(current, type, mode, out, label) {
    const job = new Worker('./worker/flac-worker.js');
    let settle;
    const done = new Promise((resolve, reject) => {
        settle = { resolve, reject };
        job.onmessage = async (event) => {
            const data = event.data;
            if (data.type === 'PROGRESS') {
                setProgress(data.fraction, `${label} ${Math.round(100 * data.fraction)}%`);
                return;
            }
            job.terminate();
            if (data.type === 'DONE') { resolve(await openTakeFile(out)); }
            else { reject(new Error(data.type === 'CANCELLED' ? 'cancelled' : data.message || `${label} failed`)); }
        };
        job.onerror = (event) => { job.terminate(); reject(new Error(event.message || `${label} failed`)); };
    });
    job.postMessage({ type, wav: TAKE_WAV, out, gain: current.gain(mode), limit: mode === 'claps' });
    return {
        done,
        cancel: () => { job.terminate(); settle.reject(new Error('cancelled')); },
    };
}

/** The progress line once a copy is made or given up: what the take is doing. */
function restoreProgressLabel(text) {
    if (state === 'paused') { setLiveLabel(); } else { setProgress(text === 'done' ? 1 : 0, text); }
}

/** Play another file of the take from where the player is, playing on if it was. */
function switchPlaybackFile(file) {
    const audio = elements.audio;
    // Before the metadata of the last file is in, its own listeners still place the playhead.
    const placed = audio.readyState >= HTMLMediaElement.HAVE_METADATA;
    const position = audio.currentTime;
    const playing = !audio.paused;
    audio.src = take.playbackUrl(file);
    if (!placed) { return; }
    audio.addEventListener('loadedmetadata', () => {
        audio.currentTime = Math.min(position, audio.duration || position);
        if (playing) {
            audio.play().catch((error) => {
                if (error.name !== 'AbortError') { console.warn('playback failed:', error); }
            });
        }
        showPlayhead();
    }, { once: true });
}

/** Play the take at the loudness the switches select, making its copy first if need be. */
async function applyLoudness() {
    const current = take;
    if (!current) { showGain('raw'); return; }
    const mode = loudnessMode();
    const wasRendering = rendering !== null;
    cancelRendering();
    let file = mode === 'raw' ? current.file : current.copies.get(mode);
    // A copy given up for one that exists (or the raw take) leaves its progress behind.
    if (file && wasRendering) { restoreProgressLabel('done'); }
    if (!file) {
        if (!(await hasRoomFor(current.copyBytes))) {
            alertUser('There is not enough storage space to play the recording louder.', 'warning');
            return;
        }
        if (take !== current || loudnessMode() !== mode) { return; }
        const label = mode === 'claps' ? 'claps' : 'loudness';
        const job = processTake(current, 'RENDER', mode, playbackFileName(mode), label);
        rendering = job;
        try {
            file = await job.done;
        } catch (error) {
            if (rendering === job) { rendering = null; }
            if (error.message === 'cancelled') { return; }
            restoreProgressLabel('failed');
            alertUser(`Could not make the louder recording: ${error.message}`);
            return;
        }
        if (rendering === job) { rendering = null; }
        if (take !== current || !file) { return; }
        current.copies.set(mode, file);
        restoreProgressLabel('done');
    }
    // The switches may have moved on while the copy was made: that change has its own turn.
    if (take !== current || loudnessMode() !== mode) { return; }
    if (current.playing !== file) { switchPlaybackFile(file); }
    showGain(mode);
    await current.dropCopies(mode);
}

elements.loudness.addEventListener('change', () => {
    if (!elements.loudness.checked) { elements.claps.checked = false; }
    saveLoudness();
    applyLoudness();
});
elements.claps.addEventListener('change', () => {
    if (elements.claps.checked) { elements.loudness.checked = true; }
    saveLoudness();
    applyLoudness();
});

// --- FLAC download --------------------------------------------------------------------------

/** Convert the take's WAV file to a FLAC of a mode (in a worker, in blocks). Returns the FLAC File. */
function encodeFlac(current, mode) {
    return processTake(current, 'ENCODE', mode, flacFileName(mode), 'FLAC').done;
}

// The title the system shows is the name given to the take, as it is when play is pressed. The
// name cannot be changed while the take plays.
function showTakeNameAsTitle() {
    if (!take) { return; }
    setMediaTitle(cleanFileName(elements.downloadName.value, defaultTakeName(session?.startedAt)));
}
elements.audio.addEventListener('play', showTakeNameAsTitle);
for (const type of ['play', 'pause', 'ended', 'emptied']) {
    elements.audio.addEventListener(type, () => {
        elements.downloadName.disabled = !elements.audio.paused;
    });
}

elements.downloadName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { elements.download.click(); }
});

/** The FLAC file as a download through the browser: it chooses the name when one exists already. */
function downloadThroughLink(file, name) {
    const link = document.createElement('a');
    const url = URL.createObjectURL(file);
    link.href = url;
    link.download = `${name}.flac`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * Ask where to save the file, with the Save As dialog of the browser (Chrome and Edge on a computer),
 * which asks before it replaces a file of the same name. Returns the file handle, null if there is no
 * such dialog (the caller then downloads through a link), or false if the dialog was cancelled. It has
 * to be called straight from the click: the dialog is refused once the FLAC has been made.
 */
async function askWhereToSave(name) {
    if (typeof window.showSaveFilePicker !== 'function') { return null; }
    try {
        return await window.showSaveFilePicker({
            suggestedName: `${name}.flac`,
            types: [{ description: 'FLAC audio', accept: { 'audio/flac': ['.flac'] } }],
        });
    } catch (error) {
        return error.name === 'AbortError' ? false : null;
    }
}

elements.download.addEventListener('click', async () => {
    if (!take || flacBusy) { return; }
    // What was typed, cleaned; shown back so that the field says what the file is called.
    const name = cleanFileName(elements.downloadName.value, defaultTakeName(session?.startedAt));
    elements.downloadName.value = name;
    flacBusy = true;
    renderControls();
    try {
        const handle = await askWhereToSave(name);
        if (handle === false) { return; }
        const mode = loudnessMode();
        const flac = take.flacs.get(mode) ?? await encodeFlac(take, mode);
        take.flacs.set(mode, flac);
        if (handle) {
            const writable = await handle.createWritable();
            try {
                await writable.write(flac);
                await writable.close();
            } catch (error) {
                await writable.abort().catch(() => {});
                throw error;
            }
            // The name may have been changed in the dialog.
            elements.downloadName.value = cleanFileName(handle.name, name);
        } else {
            downloadThroughLink(flac, name);
        }
        take.downloaded = true;
        setProgress(1, 'done');
    } catch (error) {
        setProgress(0, 'failed');
        alertUser(`Could not make the FLAC file: ${error.message}`);
    } finally {
        flacBusy = false;
        renderControls();
    }
});

// Output device: Safari has no setSinkId, so the menu stays hidden there.
if (typeof HTMLMediaElement.prototype.setSinkId === 'function') {
    elements.outputSetting.classList.remove('d-none');
    elements.outputDevice.addEventListener('change', async () => {
        storedDevices.outputDevice = '';
        if (await useOutputDevice()) { storeSetting('outputDevice', elements.outputDevice.value); }
    });
}

navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
refreshDevices();

function takeFromLocalStorage(key) {
    try {
        const value = localStorage.getItem(key);
        localStorage.removeItem(key);
        return value;
    } catch {
        return null;   // no storage
    }
}

// The settings of the last visit; what the user has chosen in the meantime stays.
loadSettings().then((settings) => {
    if (!loudnessChosen) {
        // Version 1.1.1 and before kept it in the local storage: taken over once.
        const earlier = takeFromLocalStorage('choirPitchMonitor.loudness');
        if (settings.loudness === undefined && earlier) { storeSetting('loudness', earlier); }
        showLoudnessMode(settings.loudness ?? earlier);
    }
    if (!elements.inputDevice.value) { storedDevices.inputDevice = settings.inputDevice ?? ''; }
    if (!elements.outputDevice.value) { storedDevices.outputDevice = settings.outputDevice ?? ''; }
    return refreshDevices();
});
removeStaleTakeFiles();
renderControls();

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
elements.audio.addEventListener('play', () => {
    elements.pauseLabel.innerHTML = getPauseSvg(ICON_SIZE_PX);
    elements.pauseLabel.title = 'Pause (Space)';
});
for (const type of ['pause', 'ended', 'emptied']) {
    elements.audio.addEventListener(type, () => {
        elements.pauseLabel.innerHTML = getPlaySvg(ICON_SIZE_PX);
        elements.pauseLabel.title = 'Play (Space)';
    });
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
for (const type of ['play', 'pause', 'ended', 'emptied']) {
    elements.audio.addEventListener(type, () => axis.setPlaying(!elements.audio.paused));
}
// A cursor left behind by a finger would hold the zoom away from the playhead.
elements.audio.addEventListener('play', () => axis.clearHeldCursor());
for (const type of ['timeupdate', 'seeked', 'loadedmetadata', 'durationchange']) {
    elements.audio.addEventListener(type, showPlayhead);
}

// --- lock screen and system media controls ---------------------------------------------------
// The Media Session API gives the system (the iOS lock screen and Control Center, Android, the
// media keys of a computer) a title, artwork and the player's controls. Without it the system
// shows only the page's title, and a scrubber it cannot position.
const mediaSession = 'mediaSession' in navigator ? navigator.mediaSession : null;
// Square, without rounded corners: the system rounds the artwork itself.
const MEDIA_ARTWORK = [1024, 512, 256, 128].map((size) => ({
    src: `./icons/pitchmonitor-icon-square-${size}.png`, sizes: `${size}x${size}`, type: 'image/png',
}));

/** The title the system shows for the recording on the audio player; null for none. */
function setMediaTitle(title) {
    if (!mediaSession) { return; }
    mediaSession.metadata = title === null ? null : new MediaMetadata({
        title,
        artist: 'Choir Pitch Monitor',
        artwork: MEDIA_ARTWORK,
    });
}

/** Tell the system where the player is, so that its scrubber and times are right. */
function updateMediaPosition() {
    const { duration, currentTime, playbackRate } = elements.audio;
    if (!mediaSession || !Number.isFinite(duration) || duration <= 0) { return; }
    try {
        mediaSession.setPositionState({
            duration,
            playbackRate: playbackRate > 0 ? playbackRate : 1,
            position: Math.min(Math.max(0, currentTime), duration),
        });
    } catch {
        // A value the browser rejects (a rate it cannot report) only costs the scrubber.
    }
}

if (mediaSession) {
    const handlers = {
        play: () => elements.audio.play().catch((error) => {
            if (error.name !== 'AbortError') { console.warn('playback failed:', error); }
        }),
        pause: () => elements.audio.pause(),
        seekto: (details) => {
            if (Number.isFinite(details.seekTime)) { seek(details.seekTime); }
        },
    };
    for (const [action, handler] of Object.entries(handlers)) {
        try {
            mediaSession.setActionHandler(action, handler);
        } catch {
            // An action this browser does not know.
        }
    }
    for (const type of ['loadedmetadata', 'durationchange', 'seeked', 'ratechange', 'play', 'pause']) {
        elements.audio.addEventListener(type, updateMediaPosition);
    }
}

// --- the minimised view -----------------------------------------------------------------------
// A strip for a conductor's glance (see js/mini-mode.js): record and stop, download, live monitoring,
// the keys, and the drift and spread as two coloured bands with their values. Its buttons stand in for
// the page's own, which stay where they are, hidden, and keep all the state.

// The record or microphone button of the strip has already asked for the key, from the click itself.
let miniKeyAsked = false;
const miniMessages = [];   // what the page showed as alerts while the strip was on show
// Apple's touch devices draw a menu of several entries themselves; elsewhere such a menu is a list box.
const NATIVE_MULTI_SELECT = navigator.maxTouchPoints > 1 && /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent);
elements.miniOtherKeys.classList.toggle('d-none', !NATIVE_MULTI_SELECT);
elements.miniOtherKeysButton.classList.toggle('d-none', NATIVE_MULTI_SELECT);

const isTaking = () => state === 'recording' || state === 'paused';

/** The strip's buttons and keys, following the page's (see renderControls). */
function renderMiniControls() {
    if (!miniMode) { return; }
    const taking = isTaking();
    // One button records and stops; a take that was paused in the page is stopped from here.
    elements.miniRecord.innerHTML = taking ? getStopSvg(ICON_SIZE_PX) : getRecordSvg(ICON_SIZE_PX);
    const recordLabel = taking ? 'Stop recording' : 'Record';
    elements.miniRecord.title = `${recordLabel} (R)`;
    elements.miniRecord.setAttribute('aria-label', recordLabel);
    elements.miniRecord.disabled = taking ? elements.stop.disabled : elements.record.disabled;

    elements.miniMic.innerHTML = state === 'live' ? getMicSvg(ICON_SIZE_PX) : getEmptyMicSvg(ICON_SIZE_PX);
    elements.miniMic.setAttribute('aria-pressed', String(state === 'live'));
    elements.miniMic.disabled = elements.micToggle.disabled;

    elements.miniDownload.classList.toggle('d-none', elements.downloadRow.classList.contains('d-none'));
    elements.miniDownload.disabled = elements.download.disabled;

    elements.miniKey.value = elements.key.value;
    const others = selectedOtherKeys();
    const othersDisabled = elements.otherKeysButton.disabled;
    elements.miniOtherKeysLabel.textContent = others.length > 0 ? `+${others.length}` : '+';
    elements.miniOtherKeysBox.title = `Other keys: ${others.length > 0 ? others.join(', ') : 'none'}`;
    elements.miniOtherKeysBox.classList.toggle('disabled', othersDisabled);
    elements.miniOtherKeys.disabled = othersDisabled;
    elements.miniOtherKeysButton.disabled = othersDisabled;
    otherKeyBoxes.forEach((box, index) => {
        const option = elements.miniOtherKeys.options[index];
        option.selected = box.checked;
        option.disabled = box.disabled;
        miniOtherKeyBoxes[index].checked = box.checked;
        miniOtherKeyBoxes[index].disabled = box.disabled;
    });
    if (othersDisabled) { closeMiniMenu(); }
    renderMiniValues();
}

/**
 * The values beside the bands -- at the cursor while there is one, else at the playhead -- each in the
 * colour of its band, and the key: while the microphone is in use the key the choir is in, otherwise
 * the starting key.
 */
function renderMiniValues() {
    if (!miniMode) { return; }
    const ensemble = session?.ensemble;
    const atCursor = axis.cursor !== null;
    const time = axis.cursor ?? axis.playhead;
    const index = ensemble ? latestIndex(ensemble.time, time + 1e-9) : -1;
    showMiniValue(elements.miniDrift, index >= 0 ? ensemble.keyDrift[index] : NaN, true,
        DRIFT_YELLOW, DRIFT_RED, atCursor);
    showMiniValue(elements.miniSpread, index >= 0 ? ensemble.spread[index] : NaN, false,
        SPREAD_YELLOW, SPREAD_RED, atCursor);
    elements.miniTime.textContent = atCursor ? formatTimeShort(axis.shownTime(axis.cursor)) : '';

    const listening = state === 'live' || isTaking();
    // Until the first fit the starting key is all there is to show.
    elements.miniKeyLabel.textContent = listening && index >= 0 ? ensemble.keyName[index] : elements.key.value;
    elements.miniKeyBox.title = listening ? 'Current key (tap to change the starting key)' : 'Starting key';
}

function showMiniValue(element, value, signed, yellow, red, atCursor) {
    element.textContent = formatCents(value, signed);
    element.style.color = Number.isFinite(value) ? traceColor(yellow, red, value) : '';
    element.classList.toggle('at-cursor', atCursor && Number.isFinite(value));
}

/**
 * A session started from the strip asks for the key at once, from the click: the label pulses until a
 * key is chosen, and where the browser lets a script open a menu (Chrome, Edge) the menu opens. Not
 * when a question about the last take comes first: the key stays as it is if that is answered "no".
 */
function askForKeyFromStrip() {
    if (take && !take.downloaded) { return; }
    askForKey();
    miniKeyAsked = true;
    renderMiniControls();
    try {
        elements.miniKey.showPicker?.();
    } catch {
        // Refused (Safari): the pulsing label asks instead.
    }
}

elements.miniRecord.addEventListener('click', () => {
    if (isTaking()) { elements.stop.click(); return; }
    if (elements.record.disabled) { return; }
    askForKeyFromStrip();
    elements.record.click();
});

elements.miniMic.addEventListener('click', () => {
    if (elements.micToggle.disabled) { return; }
    if (state !== 'live') { askForKeyFromStrip(); }
    elements.micToggle.click();
});

// The page's download, with the name it suggests (the time the take was begun).
elements.miniDownload.addEventListener('click', () => elements.download.click());

elements.miniKey.addEventListener('change', () => {
    elements.key.value = elements.miniKey.value;
    elements.key.dispatchEvent(new Event('change'));
});
// Closing the menu on the entry already chosen is a choice too: 'none' may be the right key.
elements.miniKey.addEventListener('blur', foldKey);

/** Tick the page's other keys as `checked(index)` says, and let the page take it from there. */
function setOtherKeys(checked) {
    otherKeyBoxes.forEach((box, index) => {
        if (!box.disabled) { box.checked = checked(index); }
    });
    elements.otherKeys.dispatchEvent(new Event('change'));
}

elements.miniOtherKeys.addEventListener('change', () => {
    setOtherKeys((index) => elements.miniOtherKeys.options[index].selected);
});
elements.miniOtherKeysMenu.addEventListener('change', () => {
    setOtherKeys((index) => miniOtherKeyBoxes[index].checked);
});

/** The strip's menu of other keys, beside the strip: below it, or right of it when it is turned. */
function openMiniMenu() {
    const menu = elements.miniOtherKeysMenu;
    menu.classList.add('show');
    const box = elements.miniOtherKeysBox.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const [left, top] = miniMode === 'v' ? [box.right + 4, box.bottom - height] : [box.left, box.bottom + 4];
    menu.style.left = `${clamp(left, 4, Math.max(4, window.innerWidth - width - 4))}px`;
    menu.style.top = `${clamp(top, 4, Math.max(4, window.innerHeight - height - 4))}px`;
}

function closeMiniMenu() {
    elements.miniOtherKeysMenu.classList.remove('show');
}

elements.miniOtherKeysButton.addEventListener('click', () => {
    if (elements.miniOtherKeysMenu.classList.contains('show')) { closeMiniMenu(); } else { openMiniMenu(); }
});
document.addEventListener('pointerdown', (event) => {
    if (!elements.miniOtherKeysMenu.classList.contains('show')) { return; }
    if (elements.miniOtherKeysMenu.contains(event.target) || elements.miniOtherKeysBox.contains(event.target)) { return; }
    closeMiniMenu();
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { closeMiniMenu(); }
});

/** A message the page showed as an alert: the strip shows a mark, and a tap on it the messages. */
function noteMiniAlert(message, variant) {
    miniMessages.push(message);
    const alert = elements.miniAlert;
    // Red once anything was an error; yellow while there have only been warnings.
    const warning = variant === 'warning' && (alert.classList.contains('d-none') || alert.classList.contains('warning'));
    alert.classList.toggle('warning', warning);
    alert.classList.remove('d-none');
    alert.title = message;
}

function clearMiniAlerts() {
    miniMessages.length = 0;
    elements.miniAlert.classList.add('d-none');
}

elements.miniAlert.addEventListener('click', () => {
    const text = miniMessages.join('\n\n');
    clearMiniAlerts();
    window.alert(text);
});

axis.subscribe(renderMiniValues);
const miniWatcher = watchMiniMode((mode) => {
    miniMode = mode;
    closeMiniMenu();
    hideOtherKeys();
    // The page shows its own alerts again.
    if (!mode) { clearMiniAlerts(); }
    renderMiniControls();
});
elements.zoomIn.addEventListener('click', () => miniWatcher.setZoomed(true));
elements.miniShrink.addEventListener('click', () => miniWatcher.setZoomed(false));

// --- keyboard shortcuts -----------------------------------------------------------------------
// Space plays or pauses, R starts a recording and stops it, M toggles live monitoring, and
// Home and End go to the start and the end of the recording. They work wherever the focus is,
// except in a field that takes the keys itself (the name of a take, a menu, a check box; a
// slider keeps Home and End), and are ignored with Ctrl, Alt or Meta held, which belong to the
// browser.
const TYPING_TARGETS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const NON_TYPING_INPUTS = new Set(['range', 'checkbox']);
let spaceHandled = false; // a button would otherwise also be pressed when Space is released

function playerAvailable() {
    return !elements.player.classList.contains('d-none')
        && !elements.player.classList.contains('inactive')
        && elements.audio.hasAttribute('src');
}

document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) { return; }
    const target = event.target;
    if (target.tagName === 'INPUT' && NON_TYPING_INPUTS.has(target.type)) {
        // A slider uses Home and End but not Space; a check box uses Space but not Home and End.
        const taken = target.type === 'range' ? ['Home', 'End'] : [' '];
        if (taken.includes(event.key)) { return; }
    } else if (target === elements.key || target === elements.miniKey) {
        // The starting key menu, closed or open, takes only the keys that choose a key (none of its
        // entries begins with R or M, so type-ahead does not need them).
        if (!/^[rm]$/i.test(event.key)) { return; }
    } else if (TYPING_TARGETS.has(target.tagName) || target.isContentEditable) {
        return;
    }

    switch (event.key) {
        case ' ':
            spaceHandled = true;
            if (!event.repeat && playerAvailable()) { togglePlayback(); }
            break;
        case 'r': case 'R':
            // R starts a recording and stops it; the button beside it pauses and resumes.
            if (!event.repeat) { (state === 'recording' || state === 'paused' ? elements.stop : elements.record).click(); }
            break;
        case 'm': case 'M':
            if (!event.repeat) { elements.micToggle.click(); }
            break;
        case 'Home':
            if (playerAvailable()) { seek(0); }
            break;
        case 'End':
            if (playerAvailable() && Number.isFinite(elements.audio.duration)) { seek(elements.audio.duration); }
            break;
        default:
            return;
    }
    event.preventDefault();
});
document.addEventListener('keyup', (event) => {
    if (event.key === ' ' && spaceHandled) {
        spaceHandled = false;
        event.preventDefault();
    }
});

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
