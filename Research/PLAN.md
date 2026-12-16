# Choir Pitch Monitor — Architecture & GUI Plan

*Draft for review, 2026-08-15. Background: [choir-pitch-monitor-conversation.md](choir-pitch-monitor-conversation.md).*

A PWA, styled and structured like `~/Documents/git/Choir-practice-midi-player/`, that loads a
single-microphone choir recording (FLAC / WAV / MP3) from disk, runs multi-F0 estimation with the
NMP salience model of Bittner et al. (2022) via TensorFlow.js, and shows how far each sounding note sits from
equal-tempered A=440, with synchronised playback through the WebAudio API. Structured so the same
analysis code can later be driven from a live microphone.

---

## 1. Decisions taken

| # | Decision | Source |
|---|---|---|
| 1 | Single microphone, no score-following, no voice-part assignment. Report **per detected note**. | earlier conversation |
| 2 | Model: the NMP salience head (`Yp`) of Bittner et al. 2022, fine-tuned (distill04) and converted to a TF.js graph model under `model/distill04_salience_tfjs/`. | user |
| 3 | Inference in the browser via **TensorFlow.js**; playback via **WebAudio API**. | user |
| 4 | Peak picking follows the paper: strict local maxima of `Yp` along frequency, kept above `tau_n`. | paper §3 |
| 5 | Off-pitch verdict is **per frame** (every 11.6 ms), not per note-event. | user |
| 6 | Reference is **fixed A=440** equal temperament. Additionally a **drift-relative view**: a toggle showing each note's deviation relative to the ensemble's median deviation, separating "this part is flat" from "the whole choir has sunk". | user |
| 7 | In-tune band boundaries (upper and lower, in cents) are **configurable**. | user |
| 8 | No build step for the app itself: vanilla ES modules, Bootstrap 5.3 dark from CDN (service-worker cached), TF.js vendored under `libraries/`. | matches midi player |

**Still open — see §9.**

---

## 2. Findings that shape the design

### 2.1 The model does its own feature extraction

The converted graph contains a `cqt2010v2` block and a `harmonic_stacking` block before the CNN, so
its input is **raw mono audio**, not a spectrogram:

```
input   audio      [1, 43844, 1]
output  output_0   [1, 172, 264]     frames x frequency bins, sigmoid, in [0, 1]
```

There is therefore no feature-extraction stage in this app at all — no CQT, no FFT, no filter bank,
no reproduction of anyone else's framing conventions. That removes the single largest source of
silent error the earlier design had.

### 2.2 Constants come from the paper, except two that do not

The paper (§3 and Fig. 1) states: 22050 Hz sample rate, 2 s input windows, a CQT with 3 bins per
semitone and a hop of ≈11 ms, 7 harmonics and 1 sub-harmonic in the harmonic stacking, and that
`Yp` — the head exported here — is the multipitch posteriorgram. The graph's own signature supplies
the rest: 43844 samples in, 172 x 264 out. The two agree, which is itself a check: 43844 / 256 is
172 frames, and 256 / 22050 is 11.61 ms.

Two things the paper does not state:

- **Where the bin grid is anchored.** 264 bins ÷ 3 per semitone = 88 semitones, the piano compass,
  so the grid spans A0–C8 and is anchored on A0 = 27.5 Hz. Which bin A0 lands on (`A0_BIN`) is set
  by the trained weights, not by the graph, so it is measured rather than assumed and re-measured
  whenever the weights change: sweep deliberately non-equal-tempered sine tones through the model
  and fit the peak bin against log2(frequency). The slope confirms 36 bins/octave; the intercept
  gives the anchor. A one-bin error is invisible and ruinous: a uniform 33.3 cent bias on every
  reading.

- **The window overlap.** Windows are trimmed by 15 frames at each end before stitching. Fig. 1
  gives the `Yp` path as Conv2D(5×5) → Conv2D(5×5) → Conv2D(3×39) → Conv2D(5×5), whose time extents
  sum to a 15-frame receptive field, i.e. 7 frames of context per side; 15 is used instead to also
  absorb edge effects from the CQT inside the graph, whose lowest bins have analysis windows far
  longer than a frame. The cost is 172/142 = 1.21x redundant work.

### 2.3 The threshold has to be tuned for the material

The paper fine-tunes τ_n per dataset, and choir recordings need a far lower value than the 0.5 that
suited the previous model. Swept on a choir excerpt:

| τ_n | peaks/frame | in band |
|---|---|---|
| 0.15 | 5.20 | 38 % |
| 0.20 | 3.03 | 39 % |
| 0.30 | 1.51 | 51 % |
| 0.50 | 0.25 | 58 % |

0.3 is the default. Below about 0.15 the output collapses into noise — 70 peaks per frame at 0.1.
Expect to retune per ensemble and room; the UI exposes it and re-derives instantly from the cached
salience map.

### 2.4 Peak picking on a 33-cent grid quantises the answer

The grid is 3 bins per semitone — **33.3 cents per bin** — and A0 = 27.5 Hz is an exact
equal-tempered pitch, so the grid lands precisely on equal temperament. Reporting bin centres would
therefore restrict every deviation to **0 or ±33.3 cents**, which is useless for judging tuning.

Sub-bin refinement is consequently not optional here. Parabolic interpolation over the peak and its
two neighbours in log-frequency recovers continuous estimates; the paper points at the same remedy,
noting that multipitch estimates "can be used to estimate continuous multi pitch estimates, by using
the amplitude values of the estimated f0 bin, and those of its neighboring bins in frequency". It
carries a small systematic bias — about +1.4 cents on equal-tempered test tones — which is well
inside the accuracy this application needs.

---

## 3. Repository layout

No bundler; ES modules loaded directly, matching the midi player.

```
choir-pitch-monitor/
├── pitch_monitor.html            main page (Bootstrap 5.3 dark)
├── pitch_monitor.css
├── pitch_monitor.js              app shell / UI controller
├── constants.js                  every shared constant, sourced per line
├── manifest.json
├── service-worker.js             versioned cache-first
├── icons/
├── js/
│   └── audio-source.js           file → mono 22050 Hz Float32Array + playback element
├── worker/
│   ├── analysis-worker.js        orchestration, progress, cancellation
│   ├── salience-model.js         windowing, inference, stitching
│   ├── backend.js                TF.js backend selection
│   └── notes.js                  peak picking, refinement, cents, ensemble drift
├── model/distill04_salience_tfjs/ converted graph model (~0.85 MB)
├── tests/
│   ├── test-backend-parity.html  every backend vs CPU, on real audio
│   └── fixtures/clip2s.wav
├── libraries/tfjs/               vendored TF.js bundle
└── build_libraries.sh
```

---

## 4. Analysis pipeline

```
┌── main thread (pitch_monitor.js) ──────────────────────────────────┐
│  file input → AudioSource                                          │
│    ├─ <audio> + MediaElementAudioSourceNode → WebAudio graph        │
│    └─ OfflineAudioContext(1, n, 22050) → mono Float32Array          │
│  peak picking · settings · CSV export                               │
└───────────────┬────────────────────────────────────────────────────┘
                │ postMessage, transferable ArrayBuffer
┌───────────────▼── analysis-worker.js ──────────────────────────────┐
│  SalienceModel: 43844-sample windows, stepping 142 frames           │
│    → graph (CQT + harmonic stacking + CNN, all internal)            │
│    → [1, 172, 264] per window, trim 15 frames each side             │
│    → stitch into [264 bins x frames], bin-major                     │
└─────────────────────────────────────────────────────────────────────┘
```

Peak picking stays on the main thread deliberately: it is cheap, and it means the threshold, the
tuning band and refinement can be changed and re-exported instantly without touching the GPU.

---

## 5. Validation

`tests/test-backend-parity.html` runs the same audio through every available backend and compares
against CPU. This is the test that matters, because TF.js's WebGL backend has been observed to
compute convolutions *wrongly* — silently, producing plausible output rather than an error. Re-run
it after any change of model, GPU or TF.js version.

Current results on the development machine (Intel UHD Comet Lake GT2, Mesa/ANGLE):

| check | result |
|---|---|
| WebGL vs CPU | max abs difference 3.0e-7 |
| sine tones at known pitches | +1.2 to +1.6 cents |
| throughput, WebGL | ~1.4 ms/frame steady state (~8x real-time) |
| throughput, CPU | ~17 ms/frame |

The previous model needed `WEBGL_EXP_CONV` to avoid a WebGL miscomputation. It is **not** set here:
that fault only ever appeared with convolutions whose im2col reduction ran into the tens of
thousands, and the largest in this model is 936. The parity test confirms the default path is
correct, so no experimental flag is traded for it.

---


## 6. GUI

Bootstrap 5.3 dark theme, same header / alert-placeholder / `button-label` idiom as
`midi_player.html`.

```
┌──────────────────────────────────────────────────────────────────────┐
│ [icon]        Choir Pitch Monitor                            v0.1    │
├──────────────────────────────────────────────────────────────────────┤
│ [alerts]                                                             │
├──────────────────────────────────────────────────────────────────────┤
│ [ Load recording ]  rehearsal.flac · 4:12 · WebGPU                   │
│ Analysing ████████████░░░░░░░  62%   2:36 / 4:12   [Cancel]          │
├──────────────────────────────────────────────────────────────────────┤
│ C6┤                                                                  │
│   ┤        ══════════▁▁▁▁         colour = cents deviation           │
│ C5┤────────────────────────────────── equal-tempered gridline        │
│   ┤   ▂▂▂▂▂▂▂          ═══════▃▃▃▃▃                                  │
│ C4┤──────────────────────────────────                                │
│   ┤ ══════      ▄▄▄▄▄▄▄▄▄                                            │
│ C3┤──────────────────────────────────                                │
│   ┤     ══════════════                          ▌ playhead           │
│ C2┤──────────────────────────────────                                │
│   └──────────────────────────────────────────────────────────────    │
│ drift ┤‾‾‾╲___╱‾‾╲______  −38 ¢          (phase 2)                   │
│ minimap ▁▁█▁▁▁▁█▁▁▁▁▁▁▁▁▁█▁▁  ⚠ click to jump   (phase 2)            │
├──────────────────────────────────────────────────────────────────────┤
│ ▶ ⏸  ⏮ ⏭   [═══════●════════]  2:36 / 4:12   speed [0.75×]          │
├──────────────────────────────────────────────────────────────────────┤
│ Sounding now                                                         │
│  A4  ──────●──    0 ¢   ▓▓▓▓▓▓▓░░  0.91                              │
│  F4  ────●────  −20 ¢   ▓▓▓▓▓░░░░  0.74                              │
│  C4  ───────●─  −40 ¢ ⚠ ▓▓▓▓▓▓░░░  0.83                              │
│  F3  ─────●───    0 ¢   ▓▓▓▓░░░░░  0.61                              │
├──────────────────────────────────────────────────────────────────────┤
│ ⚙ Settings                                                           │
│   in-tune band   lower [−20] ¢   upper [+20] ¢                       │
│   salience threshold [0.50]                                          │
│   ⬚ show deviation relative to ensemble drift                        │
│   ⬚ sub-bin refinement (see §2.4)                                    │
│   reference A = 440 Hz (fixed)      backend: WebGPU · 1.4× real-time │
└──────────────────────────────────────────────────────────────────────┘
```

The cents values shown above (0, −20, −40) illustrate §2.4: with the faithful peak picker and no
refinement, those are the only values that can appear.

**Piano roll.** Time on x, log-frequency on y, horizontal gridlines at every equal-tempered
semitone (labelled at every C). Each accepted peak is drawn as a small mark at its frequency,
so held notes read as horizontal runs. Scroll and zoom on both axes; the view follows the playhead
during playback with a "back to playhead" affordance after manual scrolling.

**Colour encoding**, one consistent scale used by the piano roll, the meters and (phase 2) the
minimap:

- inside the configured band → green
- below it → blue, saturation increasing with distance
- above it → red, saturation increasing with distance
- opacity scaled by salience, so weak detections recede

Because the verdict is per frame (decision 5), an isolated flagged frame is visually tiny; a
genuinely flat sustained note shows as a solid coloured run. No hysteresis is applied to the
verdict itself, per your choice — only the opacity-by-salience weighting keeps spurious detections
from drawing attention.

**Now sounding.** The peaks of the frame at the playhead, sorted high to low, each with note name,
signed cents, a horizontal deviation meter with the in-tune band marked, and a salience bar.
Updated at ~30 fps from the cached analysis, not recomputed.

**Settings** persist across sessions and re-render the view immediately without re-running
inference.

---

## 7. Build order

1. ~~Model conversion and benchmark spike~~ — done.
2. ~~Model runner: windowing, stitching, frequency-grid calibration~~ — done.
3. ~~App shell: file loading, progress, settings, CSV export~~ — done.
4. PWA shell: manifest, icons, versioned service worker, offline operation.
5. Visualisation: piano roll, now-sounding panel, drift curve, markers, A–B loop.

---

## 8. Known limitations, stated up front

- **Cents resolution** depends on sub-bin refinement (§2.4), which carries a ~1.4 cent bias.
- **Frequency range** is A0–C8, fixed by the model. Not a constraint for choral repertoire.
- **The threshold is material-dependent** (§2.3) and needs tuning per ensemble and room.
- **No voice-part attribution.** By design (decision 1); the conductor maps notes to parts.
- **Unisons and octaves** partially merge into a single detection — inherent to single-microphone
  multi-F0.
- The model is instrument-agnostic and was not trained specifically on choirs. The paper reports
  vocal results on solo singing (Molina, iKala) rather than ensembles, so a benchmark clip from the
  actual rehearsal room remains the honest test.

---


## 9. Resolved scope for the first milestone

**Q1 — answered: core first, headless.** No pitch visualisation yet. The first milestone is a PWA
that loads a recording, runs the full analysis pipeline with a progress bar, and **writes a CSV**
so the output can be evaluated against the Python reference and against real rehearsal recordings.
The piano roll, now-sounding panel, drift curve, markers and A–B loop all come later, once the
numbers are trusted.

This reorders §7: steps 1–3 stay, step 4 shrinks to "file picker + progress + CSV download", and
steps 5–6 move behind it.

**Q2 — answered: build sub-bin refinement, on by default.** Parabolic interpolation over the
accepted peak and its two neighbours in log-frequency, with a toggle back to raw bin centres for
inspecting the model's unmodified output.

### CSV format

One row per detected peak, so the file is directly comparable to the reference implementation's
output while carrying the extra columns needed for evaluation:

```
time_s,freq_hz,bin,salience,note,note_hz,cents,ensemble_drift_cents,in_band
0.104,220.31,180,0.83,A3,220.00,2.4,-3.1,1
```

`freq_hz` is refined unless refinement is toggled off, in which case it is the bin centre and
`cents` collapses to the {0, ±33.3} set described in §2.4. `bin` and `salience` are kept so the raw
model output can always be recovered. A second, wide-format export is emitted alongside it —
`time` followed by the frequencies sounding in that frame, tab-separated, one row per frame
including empty ones — which reads directly as a dense time series.

---

## 10. Live recording and monitoring

*Added 2026-12-06. Sections 1–9 describe the file-based app as first planned; this one is the plan
for recording from a microphone while the analysis runs. Where it differs from earlier sections,
this one wins: playback is a plain `<audio>` element (not a WebAudio graph), and the ensemble drift
and pitch-track pipeline (`worker/ensemble-pipeline.js`) is what the charts show.*

### 10.1 Requirements

- Record from the microphone **at the rate the device records at**, mono or stereo, and keep that
  rate (in the file header and in the UI).
- Analyse the audio while it is recorded, with the same pipeline as a loaded file.
- Play the recording back when stopped or paused, as with a loaded recording.
- Download the recording as **FLAC** after it is stopped.
- Takes of about **30 minutes**.
- Chromium browsers, and Safari on macOS and iOS. The current app already works in Safari on iOS.

### 10.2 Findings that shape the plan

- **The model is fixed-window and cannot run per frame.** The graph's signature is
  `[1, 43844, 1]` in and `[1, 172, 264]` out, with the CQT's `MirrorPad` and reshape constants baked
  in for that size, and a frame is only reliable once 15 frames (0.17 s) of later audio exist. Live
  analysis therefore runs the same 2 s windows as the file path, dispatched every `stride` frames;
  the cost is 172 / stride times the minimum compute.
- **Delay.** A frame appears about `stride wait + 0.17 s + T` after it was sung, where T is the
  inference time of one window; the ensemble readouts add the smoothness window (0.5 to 2 s). About
  1 s end to end is accepted. T is not known for the target devices: the only recorded figure
  (§5, development laptop) is ambiguous, so it is measured first (phase 1).
- **The trackers are already causal and frame by frame.** `PitchTracker` and `EnsembleTracker` are
  driven by the loop in `trackEnsemble()`, and `extractFramePeaks()` already serves a single live
  frame. What is file-only: the worker's single `ANALYSE` message, the fixed-size arrays of
  `extractPeaks()`, `buildPitchData()` rebuilding from frame 0, and `TimeAxis.setRecording()` taking
  a fixed duration.
- **Memory.** Stereo float32 for 30 minutes at 48 kHz is about 691 MB, int16 about 346 MB, and a
  playback `Blob` would copy it. The recording is therefore written to the **Origin Private File
  System (OPFS)** and never held in memory. OPFS is the only store; there is no in-memory fallback.
- **Rates.** The analysis needs 22050 Hz mono; the recording is kept at the device rate (44.1 kHz
  is 2:1 to the analysis rate, 48 kHz is 320:147, 96 kHz is 640:147), so the resampler must handle
  any ratio.

### 10.3 Architecture

```
mic → AudioWorklet → main thread ─┬→ int16 blocks → OPFS writer worker → WAV file (device rate)
                                  └→ float blocks → analysis worker
                                        resample → 22050 Hz mono → model windows
                                        → salience chunks → main thread
                                        → peaks → PitchTracker → EnsembleTracker → charts
```

The main thread converts each float block to int16 for the writer, then transfers the float block to
the analysis worker, so there is no extra copy and no float master of the take. Salience is not
stored (30 minutes would be about 163 MB); only the peaks are, as for a loaded file.

### 10.4 Phases

1. **Spike on real devices** (Chrome, Mac Safari, iPhone).
   - A small capture page: open the microphone from a button click and print `ctx.sampleRate` and
     `getSettings()` (which of reported / from context / unverified applies per browser).
   - Write blocks to OPFS through a worker's `createSyncAccessHandle()` for 30 minutes with the
     screen set to auto-lock; check that `getFile()` shows the written data while the handle is
     open, and note what an interruption does.
   - Log the time per window (`execute` plus `output.data()`) in the existing app to get T on each
     device. A device where T exceeds the stride only records, and analyses after stopping through
     the file path.
2. **Resampler** (`worker/resampler.js`): streaming windowed-sinc for any ratio, with the channel
   average as the downmix (as in `audio-source.js`). Test against the offline `decodeAudioData`
   result for the same WAV.
3. **Live analysis in the worker.**
   - Messages `LIVE_START {rate, channels}`, `LIVE_AUDIO`, `LIVE_STOP`, and `FRAMES {start, count,
     salience}` replies; `ANALYSE` is unchanged.
   - Refactor `SalienceModel.analyse` so the per-window step is callable. A pump loop emits frames
     `[done, available - 15)` with the same windowing as the file path, over a ring buffer of about
     3 s at 22050 Hz.
   - Adaptive stride: dispatch as soon as a minimal stride is available; when inference falls
     behind, chunks grow up to 142 frames, the file path's stride.
   - `LIVE_STOP` flushes the tail with zero padding, as the file path does.
4. **Recording storage.** One WAV file per take in OPFS, written by a worker: header first, int16
   blocks appended, size fields patched at pause and stop. Playback uses `getFile()` and an object
   URL for the `<audio>` element at pause and stop; resuming closes the URL and appends at the end
   of the take. Delete the previous take when a new one starts, and a half-written file after a
   crash. A write error stops the recording and is reported.
5. **Incremental pipeline.** Turn the loop in `trackEnsemble()` into a class with `pushFrame()`, and
   make `trackEnsemble()` a loop over it so `tests/ensemble-reference.mjs` still passes. Feed
   `extractFramePeaks` per frame into growable arrays. Revised fits replace earlier ones by index,
   as now. A key or smoothness change re-runs from the stored peaks; measure that cost at 30
   minutes (about 155k frames).
6. **Charts.** Rebuild `buildPitchData` at about 4 Hz and make it incremental only if profiling
   shows a need. `axis.extendRecording()` is called as the take grows, with the playhead at the live
   edge. The charts show a sliding window whose length follows the width of the plot:
   `TIME_SECONDS_PER_PIXEL` (0.12, in `constants.js`) seconds per pixel, so 2 minutes across 1000 px,
   with no lower or upper limit. The scale is that long even for a shorter recording, which fills
   the left of it, and for recordings loaded from a file as well. The window follows the live edge while the microphone is
   analysed, and the playhead otherwise (it turns a page when the playhead nears the right edge or
   is moved out of it). The charts only draw the part of the data inside the window.
7. **Recorder UI and session handling.**
   - Record, pause, stop; playback after stop or pause; the `<audio>` element is disabled while
     recording.
   - `AudioContext` and `getUserMedia` are started inside the Record click, with echo cancellation,
     noise suppression and AGC off. The recorded rate, channel count and the source of the rate are
     shown in the info line.
   - Input picker where `enumerateDevices` offers more than one; output picker through `setSinkId`,
     feature-detected (absent in Safari).
   - For long takes: request a screen wake lock, handle the context's `interrupted` state, and stop
     the take if the sample rate changes (for example a headset connecting on iOS).
   - On stop: flush the worker, run a final `updateEnsemble()` so corrected fits replace the
     provisional ones, and build the `AudioSource`. `AudioSource.fromRecording` needs `objectUrl`,
     `info`, `duration` and `dispose()`; nothing outside `audio-source.js` uses `source.file`.
8. **FLAC download.** libFLAC (the reference encoder) as WebAssembly, vendored in
   `libraries/libflac/` (from libflacjs; listed in `THIRD-PARTY-NOTICES.md`), at compression level 5 (level 8 gives files about 0.7% smaller but takes four times as long),
   4096-frame blocks. A first, hand-written JavaScript encoder was dropped: libFLAC is about three
   times faster (level 5 runs at about 190 times real time, so a 30 minute take takes about ten seconds) and a little
   smaller, and its files are the ones every decoder is tested against. `worker/flac-worker.js` is a
   classic worker (the library is loaded with `importScripts`). It reads the WAV in blocks as a `File`
   (no lock, so playback can go on) and writes the FLAC to a second OPFS file; as a stream encoder
   cannot go back, the minimum and maximum frame size and the MD5 are patched into the stream info
   at the end. The download is an `<a download>` of that file.

**Status (2026-12-06):** phases 2 to 8 and the UI of phase 7 are implemented. The files are
`worker/resampler.js`, `worker/live-analyser.js`, `worker/recorder-worker.js`,
`worker/flac-worker.js`, `js/capture-worklet.js`, `js/microphone.js`,
`js/live-session.js`, `js/take-recorder.js`, `js/peak-store.js`, and the controls in
`pitch_monitor.js`. Everything that can run in Node is tested (`tests/*.test.mjs`); what has not been
run is the page itself, on real devices (phase 1 and section 10.5).

### 10.5 Checks

- **Equivalence:** record a take, save its WAV, load it through the normal file path, and compare
  peaks and drift; they should agree apart from the edges.
- **Platforms:** Chrome desktop, Mac Safari and iPhone, in a tab and installed as a PWA. For each: a
  30-minute take, screen lock, a headset connecting mid-take, and playback after stopping.
- **Regression:** the file path, `tests/ensemble-reference.mjs` and `tests/test-backend-parity.html`
  still pass.

### 10.6 Risks that remain

1. T on the slowest target iPhone.
2. Whether Safari reports the device sample rate; the resampler covers a missing value, but the
   "recorded rate" label depends on it.
3. OPFS behaviour on iOS while the model also runs.
4. Cost of the ensemble re-run on a key change at 30 minutes.

---

## 11. Ensemble drift: Viterbi over key and drift

*Added 2026-12-16. Replaces the long-window key fit in `worker/ensemble.js` (§10 and earlier). Why:
[drift-lockin-analysis-2026-12-15.md](drift-lockin-analysis-2026-12-15.md); how it works, with a
step-through example: [drift-viterbi-explained.html](drift-viterbi-explained.html).*

### 11.1 Problem

On being.flac (keys 3#, 0, 2b) the old tracker slipped 100 cents after the jazzy intermezzo and
never recovered, at some smoothness settings and not at others. A key and the key a semitone higher
at 100 cents lower drift predict exactly the same notes (twins), so only the continuity of the drift
tells them apart. The old tracker kept a single path (a 4 s fit with a ×2 stay bonus) and could
never revise a wrong step. Which settings failed depended on where the fit grid happened to fall.

### 11.2 Design

- **States:** every selected key × drift from −250 to +100 cents in 2-cent steps (176 per key).
- **Hop:** 17 frames (0.2 s), on a grid from the first sample, the same for every smoothness setting.
- **Evidence per hop:** each note (SORT track) sounding in the hop casts one vote, shared by its samples,
  scored with the starting key's template shifted by drift + 100 × key offset. Votes per note, not
  per sample: per sample gave 23 % wrong drift in the simulation. Untracked samples count 1/17 of a
  vote each.
- **Transitions:** a drift move of D cents costs min(D²/2σ², J + εD); a key change costs K on top.
- **Read-out:** the best state at the newest hop is the live value. Every hop the best path is traced
  back, and fits up to the horizon are revised where it changed.
- **Key changes:** a change on the path is moved to a note onset at most 2 s before its hop, the one
  after which the samples fit the new key best (as the old trace-back did).
- **Smoothness:** the short window (0.5–2 s) refines the drift within ±50 cents of the path's drift
  and gives the spread. It no longer influences the key or the semitone.
- **Interface unchanged:** `EnsembleTracker.push()` still returns the new fit preceded by revised
  ones, identified by index. `EnsemblePipeline`, `trackEnsemble`, the charts and the live session
  needed no change.

### 11.3 Decisions (user, 2026-12-16)

| Item | Decision |
|---|---|
| Costs | J 16, K 8 (σ 3 cents per hop, ε 0.02, evidence weight 1). About twice the twin margin of J 8 / K 4; a key change needs about twice the evidence before the live value follows |
| Commit horizon | 10 s: fits older than that are final, so memory stays constant over a long take |
| Smoothness slider | Kept: it refines the drift around the path and sets the spread window |
| Key change boundary | Snapped to a note onset, not left at the path's hop |
| Live display | Live value at the cursor; the last 10 s are rewritten in place as the path changes (no separate "unsettled" styling) |

One addition made during implementation: a fit is revised only when the key in its short window
changed or the path's drift at its hop moved 10 cents or more (`KEY_FIT_REVISE_CENTS`). Without
that, the path's 2–4-cent moves far back caused about 9 re-evaluations per hop, with no visible effect.

Constants (`constants.js`): `KEY_FIT_DRIFT_STEP`, `KEY_FIT_DRIFT_SIGMA`, `KEY_FIT_JUMP_COST`,
`KEY_FIT_JUMP_SLOPE`, `KEY_FIT_KEY_COST`, `KEY_FIT_EVIDENCE_WEIGHT`, `KEY_FIT_START_STD`,
`KEY_FIT_HORIZON_SECONDS`, `KEY_FIT_REVISE_CENTS`, `KEY_FIT_ONSET_SEARCH_SECONDS`. Removed:
`KEY_FIT_LONG_SECONDS`, `KEY_FIT_RIVAL_RATIO`, `KEY_FIT_STAY_BONUS`, `KEY_FIT_KEEP_BONUS`.

### 11.4 Results (distill04 detections, all four smoothness settings)

| Song (keys) | Measure | Old tracker (0.5 / 1 / 1.5 / 2 s) | Viterbi (0.5 / 1 / 1.5 / 2 s) |
|---|---|---|---|
| being.flac (3#; 0, 2b) | wrong drift (< −100 or > +30 cents) | 46.7 / 1.3 / 0.7 / 0.7 % | 0 / 0 / 0 / 0 % |
| | key = the score's signature | 29 / 70 / 69 / 69 % | 85 / 85 / 85 / 85 % |
| | spread > 40 cents | 3.2 / 1.6 / 1.7 / 1.1 % | 1.9 / 0.6 / 0.1 / 0.0 % |
| | drift over the last 10 s | −155 / −59 / −55 / −54 | −52 / −57 / −54 / −53 |
| arcade_tja (0) | drift over the last 10 s | −191 / −193 / −190 / −188 | −188 / −192 / −190 / −187 |
| | spread > 40 cents | 1.3 / 0.5 / 0.7 / 0.4 % | 0.8 / 0.4 / 0.3 / 0.3 % |
| alles_2 (4#) | drift over the last 10 s | −76 / −75 / −74 / −74 | −76 / −75 / −74 / −74 |
| | spread > 40 cents | 2.3 / 0.8 / 0.2 / 0.0 % | 1.9 / 1.1 / 0.6 / 0.1 % |

- On arcade_tja and alles_2 the drift per 10 s block matches the old tracker to within a few cents
  throughout. The median spread is unchanged on all three songs.
- On being.flac "key = signature" cannot reach 100 %: the song is jazzy, and the arranger kept the
  signature through passages that are effectively in another key (see the analysis log). The drift
  is the measure that counts.
- **Cost:** a whole-song re-run (SORT + tracker, being.flac, 165 s) takes 0.8–1.0 s against 1.6 s
  before. 0.6 ms per hop, 0.85 revised fits per hop on average.
- **Memory:** a 30-minute take (being.flac looped) stays at about 11 MB heap.
- **Tests:** `tests/drift-recovery.test.mjs` (return after two minutes of talking), `pipeline.test.mjs`
  (frame by frame equals one go) and `live-session.test.mjs` pass.

### 11.5 Still open

1. **impossible_stukjes:** talking breaks with piano. It needs a multif0 CSV export; the return after
   talking now needs about J of evidence. `tests/drift-recovery.test.mjs` passes, but only on
   synthetic data.
2. **Tuning beyond these songs:** J, K and σ were tuned on being.flac and checked on two single-key
   songs. Parijs_dedetdoe and The A Team have distill04 exports but no known keys yet.
3. **Late samples** (a note is confirmed by SORT about 10 frames after it starts) count in the next
   hop's evidence, not their own. This had no visible effect on the regression set.
4. **The page itself** on real devices: the live chart now rewrites up to 10 s behind the cursor.
