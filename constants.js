// Single source of truth for every number shared between the model runner, the note extractor and
// the UI.
//
// The model is the "Notes and Multipitch" (NMP) salience network from:
//
//   Bittner, Bosch, Rubinstein, Meseguer-Brocal, Ewert (2022), "A lightweight instrument-agnostic
//   model for polyphonic note transcription and multipitch estimation", ICASSP.
//   (Bittner_RM_2022_*.pdf in this repository; the model is Spotify's Basic Pitch.)
//
// Only the Yp head is exported here -- the multipitch posteriorgram. The paper's own recipe for
// multipitch estimation is exactly what worker/notes.js does with it: "Multi-pitch estimates are
// created by simply peak picking Yp across frequency and retaining all peaks greater than tau_n."
//
// Values below are taken from the paper where it states them, and from the converted graph's own
// input/output signature where it does not. Both sources are noted per constant, because the two
// agree only if the constants are right -- 43844 samples at 256 hop is 172 frames, which is what
// the graph declares.

// --- Audio and time -----------------------------------------------------------------------------

// Paper section 3, Training: "the model input is 2 seconds of audio at a sample rate of 22050 Hz".
export const SAMPLE_RATE = 22050;

// Paper section 3, Harmonic Stacking: "a hop size of ~11 ms". 256/22050 = 11.61 ms, and it is the
// only power-of-two hop consistent with the graph's 43844-sample input yielding 172 frames.
export const HOP_LENGTH = 256;

export const FRAME_RATE = SAMPLE_RATE / HOP_LENGTH;        // 86.1328125 frames/s
export const FRAME_DURATION = HOP_LENGTH / SAMPLE_RATE;    // 11.61 ms

// --- Frequency grid -----------------------------------------------------------------------------

// Paper section 3: the CQT has "3 bins per semitone", and Yp "has a resolution of 3 bins per
// semitone" (Yn and Yo have 1).
export const BINS_PER_SEMITONE = 3;
export const BINS_PER_OCTAVE = BINS_PER_SEMITONE * 12;     // 36
export const CENTS_PER_BIN = 1200 / BINS_PER_OCTAVE;       // 33.333...

// From the graph's output signature: [1, 172, 264].
export const N_BINS = 264;

// NOT stated in the paper. 264 bins / 3 per semitone = 88 semitones, which is the piano compass, so
// the grid spans A0..C8 and is anchored on A0 = 27.5 Hz.
export const F_MIN = 27.5;

// Which bin A0 actually falls on. The graph does not fix this; the trained weights do, so it must be
// re-measured whenever the weights change. Measure it by sweeping non-equal-tempered sine tones
// through the model and fitting the peak bin against log2(frequency). A one-bin error is a uniform
// 33.3 cent bias on every reading.
export const A0_BIN = 0;

// Note that A0 is an exact equal-tempered pitch at A4 = 440, so the bin grid lands precisely on 0
// and +/-33.3 cents relative to every semitone -- see the note on sub-bin refinement below.

// --- Model --------------------------------------------------------------------------------------

export const MODEL_URL =
    new URL('./model/distill04_salience_tfjs/model.json', import.meta.url).href;

// From the graph's input signature: [1, 43844, 1] raw mono audio. Equals 2 * 22050 - 256, i.e. the
// paper's two seconds less one hop.
export const AUDIO_WINDOW_SAMPLES = 43844;
// From the graph's output signature: [1, 172, 264].
export const WINDOW_FRAMES = 172;

// Frames discarded from each end of every window before stitching. NOT stated in the paper; derived
// from Fig. 1, where the Yp path is Conv2D(5x5) -> Conv2D(5x5) -> Conv2D(3x39) -> Conv2D(5x5), whose
// extents along time sum to a 15-frame receptive field, i.e. 7 frames of context per side. 15 is
// used rather than 7 to also absorb edge effects from the CQT inside the graph, whose lowest bins
// have analysis windows far longer than a frame.
export const WINDOW_TRIM_FRAMES = 15;

// The paper's tau_n, which it fine-tunes per dataset ("we fine-tune the threshold parameter tau_n
// on the validation dataset"), so there is no universal value to take from it, and a value tuned
// for one model does not carry over to another: re-run tests/threshold-sweep.mjs whenever
// MODEL_URL changes.
//
// Sweep for distill04 on "The A Team" (Vocalcious, 3b, 221 s, four parts), whose drift of about
// +30 cents is confirmed. The drift barely depends on tau from 0.10 to 0.30; above 0.4 a growing
// share of frames goes silent. 0.17 gives ~3.5 detections per frame, about one per voice, and
// never exceeds MAX_FRAME_PITCHES. The UI exposes the threshold and re-derives instantly.
//
//   tau    peaks/frame   voiced   drift 25/50/75%/end   spread
//   0.10      4.20        98%       26  10  31  23      16.5
//   0.17      3.50        97%       26  10  32  23      16.1
//   0.30      2.58        92%       26  10  30  24      15.4
//   0.50      1.40        72%       26  15  30  25      14.7
export const DEFAULT_THRESHOLD = 0.17;

// --- Tuning -------------------------------------------------------------------------------------

export const REFERENCE_A4 = 440;           // fixed, by design decision 6 in PLAN.md

// Sub-bin refinement matters more with this model than the resolution alone suggests. At 33.3 cents
// per bin, and with the grid aligned exactly to equal temperament (see F_MIN), a raw bin centre can
// only ever report 0 or +/-33.3 cents of deviation. The paper anticipates this: multipitch estimates
// "can be used to estimate continuous multi pitch estimates, by using the amplitude values of the
// estimated f0 bin, and those of its neighboring bins in frequency" -- which is the parabolic
// interpolation in worker/notes.js.
export const DEFAULT_REFINE = true;

// --- Ensemble drift and spread ------------------------------------------------------------------
//
// Ported from the key fit and spread sections of scripts/script_analyse_ensemble_drift.m, which is
// where these values were tuned; see worker/ensemble.js for what each one does.

// The script reads the per-frame note CSV, which carries at most this many pitches per frame (the
// most salient ones), and ignores pitches outside the f0 range below. The tracker applies the same
// limits so that it sees exactly the detections the script was tuned on.
export const MAX_FRAME_PITCHES = 8;
export const ENSEMBLE_F_MIN = 30;          // Hz
export const ENSEMBLE_F_MAX = 3000;        // Hz

// Key and semitone come from a Viterbi tracker over (key, drift) states; see worker/ensemble.js.
// The short window is the user's smoothness setting: it only refines the drift within
// +/-KEY_FIT_JUMP of the Viterbi path, and the spread is measured over it, so both still show quick
// changes. It does not change the key or the semitone. Converted to the nearest number of frames.
export const KEY_FIT_SMOOTHNESS_MIN = 0.5;       // s
export const KEY_FIT_SMOOTHNESS_MAX = 2;         // s
export const KEY_FIT_SMOOTHNESS_STEP = 0.5;      // s
export const KEY_FIT_SMOOTHNESS_DEFAULT = 1;     // s
export const KEY_FIT_HOP_FRAMES = 17;            // 0.197 s: one Viterbi step, and one fit, per hop

export const KEY_FIT_TEMPLATE_WIDTH = 20;  // cents width of each template note (sigK)
export const KEY_FIT_START_RANGE = 100;    // cents; the choir is assumed to start within this of pitch (startK)
export const KEY_FIT_START_STD = 50;       // cents; Gaussian prior on the starting drift, within the range above
export const KEY_FIT_JUMP = 50;            // cents; the short window refines the drift within this of the path

// Fewer samples in a short window than this many per frame of the window: no drift and no spread
// (minDetK in the script). The app feeds the tracker only the unmasked samples of confirmed pitch
// tracks; 0.5 means on average half a sample per frame, e.g. a single steady voice for half of the
// window.
export const KEY_FIT_MIN_DETECTIONS_PER_FRAME = 0.5;

// The drift the tracker may report, in cents from pitch, and its grid. The range has to stay
// narrower than 500 cents: a scale shifted by a fourth or fifth shares 6 of its 7 notes, so both of
// those shifts must fall outside it. It has to be wide enough for real drift: about -200 cents was
// confirmed by piano on arcade_tja.
export const KEY_FIT_DRIFT_MIN = -250;     // cents
export const KEY_FIT_DRIFT_MAX = 100;      // cents
export const KEY_FIT_DRIFT_STEP = 2;       // cents between drift states; well below KEY_FIT_DRIFT_SIGMA

// Viterbi costs, per hop, in the units of the evidence (one note on a scale note scores about 0.7,
// one between scale notes about -0.3). Simulated on being.flac (key changes), arcade_tja and
// alles_2: Research/drift-lockin-analysis-2026-12-15.md.
// - A drift move of D cents costs min(D^2 / (2 KEY_FIT_DRIFT_SIGMA^2), KEY_FIT_JUMP_COST +
//   KEY_FIT_JUMP_SLOPE D): a slow sag is cheap, a real jump (after talking, a piano entry) costs
//   about the floor, and the slope keeps jumps beyond it from all costing the same.
// - A key change costs KEY_FIT_KEY_COST on top.
// A key a semitone up at drift d - 100 predicts exactly the same notes as the key at d (a twin), so
// only these costs keep the drift from slipping 100 cents. Around a key change the twin trails by
// KEY_FIT_JUMP_COST + 100 KEY_FIT_JUMP_SLOPE - KEY_FIT_KEY_COST: keep the jump cost at least twice the
// key cost. 16 / 8 had twice the margin of 8 / 4 on being.flac; key changes then need about twice
// the evidence before the live value follows.
export const KEY_FIT_DRIFT_SIGMA = 3;      // cents per hop
export const KEY_FIT_JUMP_COST = 16;
export const KEY_FIT_JUMP_SLOPE = 0.02;    // per cent
export const KEY_FIT_KEY_COST = 8;
export const KEY_FIT_EVIDENCE_WEIGHT = 1;

// The live value is the best state at the newest hop. Every hop, the best path is traced back and
// fits up to KEY_FIT_HORIZON_SECONDS old are revised where it changed; older fits are final. On
// being.flac the path 8 s back already equalled the whole-song path.
export const KEY_FIT_HORIZON_SECONDS = 10;
// A fit is revised when the key in its short window changed, or when the path's drift at its hop
// moved this far from the drift it was refined around. The path's drift moves by a step or two far
// back now and then, which hardly changes the refinement (+/-KEY_FIT_JUMP, weighted by
// KEY_FIT_MOVE_STD); revising every fit for it cost about 9 re-evaluations per hop.
export const KEY_FIT_REVISE_CENTS = 10;
// A key change on the path is moved to the note onset, at most this far before its hop (or within
// the hop), after which the samples fit the new key best. The path alone placed changes 0.7-1.4 s
// late on being.flac.
export const KEY_FIT_ONSET_SEARCH_SECONDS = 2;
// The short window's refinement is weighted by a Gaussian of KEY_FIT_MOVE_STD on its distance from
// the path's drift.
export const KEY_FIT_MOVE_STD = 25;        // cents

// --- Pitch tracks ---------------------------------------------------------------------------------
//
// The ensemble is measured only on the unmasked samples of pitch tracks, found causally with SORT
// (Bewley et al., 2016) in one dimension: worker/pitch-tracker.js. The first frames of a note are
// unreliable -- the pitch scoops up to the note -- so they are masked, and detections that never
// settle into a track (noise, overtones, a voice that just breathes) are left out altogether.
export const TRACK_MAX_GAP_FRAMES = 3;     // frames a track may go undetected before it ends
export const TRACK_MASK_FRAMES = 5;        // frames after a track starts whose samples are masked
export const TRACK_MAX_DISTANCE_CENTS = 50; // furthest a detection may be from a track's prediction
export const TRACK_MIN_HITS = 10;          // detections a track needs to be confirmed (and kept)

// Kalman filter of each track: state is pitch (cents) and its velocity (cents/frame), constant
// velocity with random acceleration. Not user settings; chosen so the filter follows vibrato
// (about +/-50 cents at 6 Hz, i.e. up to ~10 cents/frame^2) without chasing single-frame noise.
export const TRACK_MEASUREMENT_STD_CENTS = 25;   // std of a detection around the true pitch
export const TRACK_ACCELERATION_STD = 2;         // cents/frame^2
export const TRACK_INITIAL_VELOCITY_STD = 15;    // cents/frame, uncertainty of a new track's velocity

// Fixed vertical ranges of the drift and spread plots, in cents.
export const DRIFT_PLOT_MIN = -200;
export const DRIFT_PLOT_MAX = 50;
export const SPREAD_PLOT_MIN = 0;
export const SPREAD_PLOT_MAX = 100;

// Trace colours: green at 0, yellow at the first value, red at and beyond the second, blended in
// between. Drift is judged by its size in either direction.
export const DRIFT_YELLOW = 50;
export const DRIFT_RED = 100;
export const SPREAD_YELLOW = 25;
export const SPREAD_RED = 50;

// Fisheye zoom of the two charts' time axis (js/fisheye.js, after Sarkar & Brown, 1992, "Graphical
// fisheye views of graphs"). The zoom slider sets the magnification at the focus: 1 leaves the axis
// linear, 5 stretches it five times there. The outer FISHEYE_DEMAGNIFICATION_WIDTH of the lens is
// squeezed so that the mapping is continuous and has slope 1 at the lens edge, where it meets the
// untouched axis. A narrower rim allows a higher magnification at the focus (about 7 at 0.2).
// D_max is the distance from the focus to the edge of the lens, so the lens stays inside the
// recording and everything beyond it is untouched.
// Playback speed of the player, set with a slider.
export const PLAYBACK_RATE_MIN = 0.75;
export const PLAYBACK_RATE_MAX = 1.5;
export const PLAYBACK_RATE_STEP = 0.05;

// The charts show this many seconds for every pixel of their width, so a wider screen shows more
// time (2 minutes across a plot 1000 px wide), without a lower or upper limit. A longer recording
// slides: the window follows the live edge while the microphone is analysed, and the playhead when a
// recording is played.
export const TIME_SECONDS_PER_PIXEL = 0.12;

// The width the window is first worked out for, until a chart has been laid out and reports its own.
export const TIME_DEFAULT_PLOT_WIDTH = 1000;

export const FISHEYE_D_MAX = 60;            // s, D_max
export const FISHEYE_DEMAGNIFICATION_WIDTH = 0.28;   // fraction of D_max, between 0 and 1
export const FISHEYE_MAGNIFICATION_MAX = 5;         // the slider runs from 1 to this, in steps of 0.1

// --- Live monitoring and recording ---------------------------------------------------------------

// The model is dispatched on a window as soon as this many new frames are final, which is 0.26 s of
// audio; when inference cannot keep up, the pending frames pile up and the next window takes more of
// them, up to the 142 that a window can hold (the same stride as analysing a file).
export const LIVE_MIN_STRIDE_FRAMES = 22;

// Frames of microphone audio per block posted from the capture worker (85 ms at 48 kHz).
export const LIVE_CAPTURE_BLOCK_FRAMES = 4096;

// The charts are redrawn from the live analysis at most this often.
export const LIVE_CHART_REFRESH_MS = 250;
