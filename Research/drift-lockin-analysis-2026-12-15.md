# Drift lock-in on being.flac after the jazzy intermezzo (analysis 2026-12-13, Viterbi prototype 2026-12-15)

*Claude Code sessions (Claude Opus 5.5), branch `Live-pitch-monitoring` at 4b3bb13. Analysis and an offline
prototype only: no code in the repo was changed. Supersedes `drift-lockin-analysis-2026-12-13.md`.*

**Status / where to continue:** option 5 (Viterbi over key and drift) was implemented in `worker/ensemble.js` on
2026-12-16, with J 16 / K 8, a 10 s revision horizon, the smoothness slider kept for refinement and spread, and key
changes snapped to note onsets. Results and open points: `Research/PLAN.md` §11. A step-through explanation with a
hand-made example: `Research/drift-viterbi-explained.html`. Session 2026-12-16 also ran the prototype on arcade_tja
(key 0) and alles_2 (4#): it matched the old tracker within a few cents, and semitone decoy keys (arcade +5b, 5#;
alles +1b, 3b) were never chosen offline; twin margin about J + ε·100 − K (4.9 at J 8/K 4, 8.9 at J 16/K 8).

## User prompts (verbatim)

Session 2026-12-13:

1. > After the last change, when analysing being.flac with the app (starting key 3#, other keys 0, 2b). In practice it does not drop more than 50 cents (because of piano accompianment at places). However, at 1:45 in the recording, the drift is correctly estimated for smoothness settings 0.5 and 1.5 seconds (key detected 3#), but for settings 1.0 and 2.0 seconds the drift is too much (key detected 2b). Analyse the cause (drift algorithm and key detection algorithm) and suggest options how to improve that.
2. > After the indicated time, the drift estimate does not recover to the correct value until the end of the song for smoothness 1.0 and 2.0
3. > At that part there is a very jazzy intermezzo
4. > I have to go. Log this analysis and the verbatim prompts, so we can continu later

Session 2026-12-15:

5. > @Research/drift-lockin-analysis-2026-12-13.md  : elaborate on option 5
6. > Just give it here. Do not adapt the document
7. > Is the current implementation smoothness setting dependent? I would expect it only follows the long window (option 1)
8. > For option 5, the hidden states are the different selected keys, adjusted for the drift?
9. > Could the SORT algorithm also help to track keys?
10. > Should the winner not be the key that has the smallest drift?
11. > Not clear why option 5 avoids this issue
12. > simulate option 5 with being.flac and show what happens near the previously discussed points in the song.
13. > The other songs do not have key changes. I can give the ground truth for being.flac from the sheet music. Which parts of the song would you like to know?
14. > 0:0.0-0:13.5; 3# | 0:13.5-0:33.2 ; 0 |  0:33.2-0:57.0; 3# | 0:57.0-1:15.8; 0 | 1:15.8-1:31.5; 3# | 1:31.5-1:34.8; 2b | 1:34.8-1:38.0; 3# | 1:38.0-1:41.2; 2b | 1:41.2-end; 3#
    > (jazzy part 1:27.8-1:41.2)
15. > I do not care that much about the jazzy part
16. > It is a very jazzy song with accidentals before notes, so it could very well fit another key better in some places, but the arranger did not change the accidentals at the start of bars
17. > Accumelate these research results in the @Research/drift-lockin-analysis-2026-12-13.md  (rename it to the current date). Also store the ground truth keys for being.flac
    > It should be sufficient for you to continue another time without this chat

## Data

- Detections: `~/Downloads/being_distill04_multif0.csv` (164 s; fed with salience 1, so not identical to the app's run).
- Score: `~/Downloads/975 Being alone at christmas SATB.mid` (136 bpm, MIDI time differs from the recording).
  Key signatures (MIDI seconds): 3# 0.0, 0 15.9, 3# 37.1, 0 63.5, 3# 84.7, 2b 102.4, 3# 105.9, 2b 109.4, 3# 112.9.
- App settings in the user's report: starting key 3#, other keys 0, 2b.

### Ground truth: key signatures in the recording (from the user, prompt 14)

| recording time | key signature |
|---|---|
| 0:00.0 – 0:13.5 | 3# |
| 0:13.5 – 0:33.2 | 0 |
| 0:33.2 – 0:57.0 | 3# |
| 0:57.0 – 1:15.8 | 0 |
| 1:15.8 – 1:31.5 | 3# |
| 1:31.5 – 1:34.8 | 2b |
| 1:34.8 – 1:38.0 | 3# |
| 1:38.0 – 1:41.2 | 2b |
| 1:41.2 – end | 3# |

Jazzy part: 1:27.8 – 1:41.2 (87.8–101.2 s). In seconds: `[[0,'3#'],[13.5,'0'],[33.2,'3#'],[57.0,'0'],[75.8,'3#'],[91.5,'2b'],[94.8,'3#'],[98.0,'2b'],[101.2,'3#']]`.

**Caveat (user, prompt 16):** the song is very jazzy, with accidentals written before notes; the arranger did not
change the key signature for passages that are effectively in another key. So the signatures are not a reliable
truth for the *local* key. Example: at 27–33.2 s the detected notes are F 23 %, A# 23 %, C 13 %, D 13 % (81 % in
2b, 55 % in 0), so reading 2b there is musically defensible. **The drift is the measure that counts**; key readings
of a related key at the same drift are harmless (only twins 100 cents away are errors).

User priorities: the jazzy part's key readout does not matter (prompt 15); it only has to be crossed without the
drift slipping. Typical true drift in this recording: about -10 to -60 cents (the user: it does not drop more than
50 cents, because of piano accompaniment in places).

## Cause of the lock-in (2026-12-13)

1. **Exact ambiguity in the key set.** 2b (Bb major) is 3# (A major) a semitone up, so "3# at d" and "2b at d-100"
   score exactly alike in every window ("2b at d" = "0 at d-200" too, in range while d > -50). Only drift continuity
   tells these *twins* apart.
2. **The intermezzo has no key information.** The long fit lands on arbitrary readings there ("0@-230",
   "2b@-108", ...). Which side it ends on depends on tiny differences.
3. **Lock-in by KEY_FIT_STAY_BONUS = 2.** Back in 3# at about -50, the tracker sits at "2b@-150"; the correct
   "3#@-50" has exactly the same raw score but no stay bonus, so it scores 0.50 relative at every fit to the end
   (log: `2b@-150*=1.00 3#@-50=0.50`). Key-0 passages give raw evidence for the correct reading (x1.06-1.3,
   e.g. 140-148 s), never x2, so it never recovers. The current tracker is in effect a Viterbi with a beam of one:
   continuity from a single point, never revised.
4. **Smoothness only moves the fit grid** (confirmed 2026-12-15 by reading the code). `#fitLong` always uses the
   4 s window, and `#expire` keeps more than a long window, so neither depends on smoothness. But fits (long fit
   included) run at `#nextFitFrame() = firstFrame + short + n*17` (worker/ensemble.js:320). Short = 43/86/129/172
   frames = 9/1/10/2 mod 17, so 0.5~1.5 and 1.0~2.0 fit at nearly the same frames. The long fit is path dependent
   (stay bonus around the previous fit), so a phase shift of a few frames can flip an exact tie (82.5 s) and each
   setting then follows its own chain. Which pair fails is chance: in the app 1.0/2.0 failed; offline through SORT
   0.5 slipped (at 82.5 s: drift -60 midway between equal readings -8 and -108, stay window reached -108).
5. Side note: 3# and 0 often compete at the same drift (music around A B D E), so the key readout flickers; the
   drift is not affected.

## Experiments (2026-12-13)

- Shadow hypotheses at +/-100 cents accumulating log(raw score ratio), switch at threshold T: **worse**. T=2/3 made
  the correct settings wrong (~38 % of fits below -100): switched at 100.5 s on intermezzo windows. T=5 changed
  nothing. Reason (2026-12-15): it compared score *ratios*, which weigh a weak noisy window like a clear one.
- Long-fit quality (best score / samples, per 4 s block): intermezzo 0.14-0.17, but normal passages dip to
  0.10-0.16 too. A weak gate on its own.

## Options

1. **Fixed fit grid** (long fits on a grid from firstFrame, independent of smoothness). Easy; all settings then fail
   or succeed together. Prerequisite for option 5 either way.
2. **Hold key and semitone when no key fits.** (Subsumed by 5.)
3. **Break exact ties with a slow drift anchor.** (Subsumed by 5.)
4. **Recovery from evidence** with a quality gate. (Subsumed by 5.)
5. **Viterbi over (key, drift)**: see below. Simulated: works.
6. **Ordered key list** entered by the user (fits into 5 as a transition matrix).

Rejected idea (prompt 10): *pick the key with the smallest |drift|*. Equivalent to reading the drift modulo 100
when semitone-related keys are selected: in a 2b passage with the choir more than 50 cents flat, `2b@-60` loses to
its twin `3#@+40` (wrong key, drift off by 100); fails on arcade_tja-like drifts (-190) and on semitone-up
modulations. Usable only as a weak prior (start prior, small λ·d² cost, or a per-song narrower drift range).

Revised recommendation (2026-12-15): option 1, then option 5. Building 2 + 3 first would be thrown away.

## Option 5 design

- **States:** (key k ∈ selected keys, drift d on a grid over KEY_FIT_DRIFT_MIN..MAX = -250..100). Each state
  predicts the template shifted by `d + 100·k` (as one candidate in `#fitLong`). Drift must be part of the state
  (not one drift per key): twins share the same template shift; only the path into them differs, so each
  (key, drift) needs its own history. Prototype: 2-cent grid, 3 keys -> 528 states, full transitions, ~3 s per song
  offline in node.
- **Emissions per hop, not per 4 s window.** The long-fit score is linear in the histogram, so a 4 s score = the sum
  of ~20 hop scores. Emission = β · Σ over the hop's samples of template(cents − shift), with **one vote per note per
  hop** (each sample weighted 1/(samples of its SORT track in this hop)). Flat histograms (intermezzo, talking)
  give nearly equal emissions to every state, so the path holds: a built-in quality gate.
- **Transitions (log costs per hop):** drift move Δ: `min(Δ²/2σ², J + ε·Δ)` (Gaussian walk with a floor for real
  jumps; ε keeps rising past the floor so twins beyond it don't tie); key change: K. Start prior: starting key only,
  drift Gaussian σ 50 within ±100.
- **Why it avoids lock-in:** twins have identical emissions forever, so their path costs differ only by
  transitions; the twin path has to pay a 100-cent jump and stays behind. Unlike the current tracker, the best path
  into *every* state is kept, so a doubtful step is undone by later evidence and the trace-back rewrites history.
- **Key insight from the simulation:** the margin protecting against a twin settles at about **J + ε·100 − K**,
  not J + K: at a 2b↔3# change the twin path can say "no modulation, drift jumped 100" instead of paying K. So the
  protection is weakest where semitone-related keys alternate (the intermezzo). Keep **J ≥ 2K**.
- **Live:** show the best state at hop t (filtered); revise fits since the divergence point when the best path's
  history changes (replaces `#traceBack` + `#history`; key-change boundary at hop resolution, onset refinement
  optional); commit beyond a horizon H (10–30 s). Offline: H = whole song.
- **Keeps:** short window (smoothness) refines ±50 around the path drift and gives the spread.
- **Goes:** `#fitLong` candidate logic, KEY_FIT_STAY_BONUS, KEY_FIT_KEEP_BONUS, long-fit rival ratio, `firstPeak`
  for the long fit. New constants: β, σ, J, ε, K, H, grid step.
- **SORT (prompt 9):** not as a key tracker (it cannot pick a winner; one score peak is several readings; tracks die
  or get noise in flat stretches). Its note tracks are essential as input: per-note weighting (see sweep), onsets
  for boundaries, pre-filtering of very short tracks.
- **Open risks:** tuning β/σ/J/K beyond one song; return after talking now needs evidence ≥ J (a second or two;
  check `tests/drift-recovery.test.mjs`); slow slides are cheap (100 cents over n hops costs ~5000/(nσ²)), keep σ
  small; long revisions live (H limits); late samples go into the current hop.

## Simulation results (2026-12-15, prototype scripts below)

Input: the samples the app pipeline (SORT + tracker) pushes into `EnsembleTracker`, captured from the CSV. Default
parameters: β 1, σ 3 cents/hop, J 8, ε 0.02, K 4, per-note weighting, hop 17 frames from the first sample.
Readouts: live (filtered argmax), lag 8 s (state as traced back 8 s later), offline (full trace-back).
Current tracker offline on this input: 0.5 slips at 82 s; 1.0/1.5/2.0 recover.

Near the points discussed (margin = how far the best rival ≥ 70 cents away trails, in log units):

```
  t(s)  cur0.5     cur1.0     | vit-live   margin  rival     | vit-lag8s  vit-offline
  82.0  2b@-108    3#@-59     | 3#@-18        5.3  2b@-110   | 3#@-18     3#@-18     <- where 0.5 slipped
  90.0  0@-96      2b@11      | 3#@-42        5.7  2b@-142   | 3#@-40     3#@-40     <- intermezzo
  93.0  0@-212     2b@-12     | 2b@-20        2.6  3#@-108   | 2b@-28     2b@-28
  98.0  3#@-274    2b@-101    | 3#@-16        0.7  2b@-86    | 3#@-28     3#@-28     <- closest call
 105.0  2b@-140    3#@-43     | 3#@-34        5.3  2b@-134   | 3#@-46     3#@-46     <- 1:45
 145.0  2b@-151    0@-45      | 3#@-36        5.5  2b@-136   | 0@-36      3#@-38
 160.0  2b@-142    0@-62      | 3#@-46        5.5  2b@-146   | 3#@-46     3#@-46
```

Parameter sweep, 60 s to end, wrong = drift < -100 or > +30 (live / lag 8 s / offline; min margin 80–110 s):

| params | wrong % | min margin |
|---|---|---|
| default | 0 / 0 / 0 | 0.7 |
| J 16, K 8 | 0 / 0 / 0 | 2.7 |
| K 2 | 0 / 0 / 0 | 2.3 |
| σ 2 / 5 / 8 | 0 / 0.8 / 1.5 live, 0 otherwise | 0.1–0.4 |
| J 6 | 1.3 / 0 / 0 | 0.0 |
| J 4 | 3.8 / 2.4 / 1.9 (brief slip 96–99 s, recovers by itself) | 0.0 |
| K 8 (J 8) | 2.3 / 0 / 0 | 0.0 |
| β 2 / 4 | 2.1 / 0 / 0 ; 8.3 / 3.6 / 3.6 | 0.1 |
| **per sample instead of per note** | **16.6 / 22.8 / 23.4** (errors all over the song) | 0.1 |

Against the ground-truth key signatures (key correct % of hops):

| section | vit live | vit lag 8 s | vit offline | cur 0.5 | cur 1.0 | cur 1.5 | cur 2.0 |
|---|---|---|---|---|---|---|---|
| whole song | 82 | 85 | 85 | 29 | 70 | 69 | 69 |
| outside jazzy part (offline) | | | 86 | 30 | 71 | 70 | 71 |
| 101.2–end (3#) | 96 | 97 | 99 | 0 | 78 | 80 | 78 |
| 94.8–98.0 (3#, intermezzo) | 13 | 63 | 63 | 81 | 0 | 0 | 0 |

Outside the jazzy part: J 16/K 8 offline 86 %, K 2 78 %, J 6 87 %; all 0 % wrong drift.
Wrong drift whole song: Viterbi 0 % in all readouts; current 49 % (0.5), 0.7–1.4 % (others).

- Intermezzo boundaries (offline): found at 92.2 / 96.2 / 98.7 / 102.1 vs truth 91.5 / 94.8 / 98.0 / 101.2:
  0.7–1.4 s late in both directions (not explained by K; maybe held notes over bar lines; onset refinement could
  help). Live lags ~2 s per change (needs K worth of evidence). Unimportant per prompt 15.
- Remaining key "errors": ends of the key-0 sections read 2b (27.1–35.0, 69.9–76.6) and 0 from 51.2 instead of
  57.0. The detected notes support those readings (table below), and per prompt 16 the music may really be in
  another key there. MIDI pitch classes for the score's 26.5–37.1 MIDI s are B 30 %, D 16 %, C 12 % (favours 0),
  so there the recording's detections differ from the MIDI; not resolved.

| recording span | signature | read | in 0 | in 3# | in 2b | most frequent detected |
|---|---|---|---|---|---|---|
| 14–27 | 0 | 0 | 80 % | 54 % | 70 % | E F C A D |
| 27–33.2 | 0 | 2b | 55 % | 32 % | 81 % | F A# C D |
| 57–70 | 0 | 0 | 84 % | 46 % | 82 % | F A C E G |
| 70–75.8 | 0 | 2b | 63 % | 48 % | 59 % | E C F G# A# |
| 51–57 | 3# | 0 | 76 % | 71 % | 57 % | E A D F C G# |

Conclusions: option 5 fixes the lock-in on being.flac; per-note weighting is essential; J ≥ 2K; candidate
settings J 16/K 8 (widest margin) or J 8/K 4 (lets the key follow local tonality, possibly better spread, since
`#spread` measures against the scale of the key in effect). Spread not yet simulated.

## Reproduction

Put the scripts in one folder (e.g. the scratchpad). Repo path is hard-coded as `REPO`.

    node capture.mjs ~/Downloads/being_distill04_multif0.csv 3# 0,2b   # -> samples.json, current_{0.5,1,1.5,2}.csv
    node blocks.mjs current_0.5.csv current_1.csv current_1.5.csv current_2.csv   # current tracker per 5 s
    node report.mjs '{}' 78-108,138-150 1    # Viterbi vs current, per second (args: params JSON, windows, step)
    node sweep.mjs                            # parameter sweep
    node truth.mjs '{}'                       # key accuracy vs ground truth, boundaries
    node pcs.mjs -35                          # pitch-class content of detected notes at drift -35

Older logging patch for `#fitLong` (prints candidates per fit; put before `const previous = this.#fit;`):

```js
const name = (st) => this.#names.get(mod(this.#offset + st, 12));
const list = candidates.filter(c => c.score >= 0.5 * top).sort((a, b) => b.score - a.score).slice(0, 6)
    .map(c => `${name(c.step)}@${c.drift}${c.score === at(c.shift) ? '' : '*'}=${(c.score / top).toFixed(2)}`);
console.error(`${(frame * FRAME_DURATION).toFixed(2)} prev ${this.#names.get(mod(this.#offset, 12))}@${drift} n=${end - start} -> ${best ? name(best.step) + '@' + best.drift : 'none'} | ${list.join(' ')}`);
```

### capture.mjs (runs the app pipeline, records the tracker's input, writes current output per smoothness)

```js
import { readFileSync, writeFileSync } from 'node:fs';
const REPO = '/home/birkeeper/Documents/git/choir-pitch-monitor';
const { FRAME_RATE } = await import(`${REPO}/constants.js`);
const { trackEnsemble } = await import(`${REPO}/worker/ensemble-pipeline.js`);
const { EnsembleTracker } = await import(`${REPO}/worker/ensemble.js`);
const [file, key, others] = process.argv.slice(2);
const rows = readFileSync(file, 'utf8').trim().split('\n').slice(1);
const frame = [], frequency = [], salience = [];
let previous = -1;
for (const row of rows) {
  const f = row.split(',');
  const fr = Math.max(previous + 1, Math.round(Number(f[0]) * FRAME_RATE)); previous = fr;
  for (let c = 1; c < f.length; c += 3) if (f[c] !== '') { frame.push(fr); frequency.push(Number(f[c])); salience.push(1); }
}
const peaks = { frame: Int32Array.from(frame), frequency: Float64Array.from(frequency), salience: Float32Array.from(salience), count: frame.length };
const orig = EnsembleTracker.prototype.push;
let log = null;
EnsembleTracker.prototype.push = function (fr, freqs, frames, tracks) {
  if (log) for (let i = 0; i < freqs.length; i++) log.push([frames ? frames[i] : fr, freqs[i], tracks ? tracks[i] : -1]);
  return orig.call(this, fr, freqs, frames, tracks);
};
for (const s of [0.5, 1, 1.5, 2]) {
  log = s === 1 ? [] : null;
  const r = trackEnsemble(peaks, previous + 1, { key, keys: others ? others.split(',') : [], smoothness: s });
  const out = ['time_s,key_drift,key'];
  r.time.forEach((t, i) => out.push([t.toFixed(3), r.keyDrift[i], r.keyName[i]].join(',')));
  writeFileSync(`current_${s}.csv`, out.join('\n'));
  if (log) writeFileSync('samples.json', JSON.stringify(log));
}
console.log('frames', previous + 1);
```

### viterbi.mjs (the option 5 prototype)

```js
import { readFileSync } from 'node:fs';
const REPO = '/home/birkeeper/Documents/git/choir-pitch-monitor';
const { scaleFromKey, tonicOfKey } = await import(`${REPO}/worker/ensemble.js`);
const { FRAME_RATE, REFERENCE_A4 } = await import(`${REPO}/constants.js`);

export function run({ key = '3#', keys = ['0', '2b'], beta = 1, sigma = 3, J = 8, eps = 0.02, K = 4,
                      step = 2, dmin = -250, dmax = 100, hop = 17, perNote = true, startSigma = 50 } = {}) {
  const samples = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url)));
  samples.sort((a, b) => a[0] - b[0]);
  const mod = (x, m) => ((x % m) + m) % m;
  // template: starting key's scale, gaussian width 20, zero mean
  const scale = scaleFromKey(key);
  const T = new Float64Array(1200);
  for (let x = 0; x < 1200; x++) for (const n of scale) { const d = Math.abs(mod(x - n + 600, 1200) - 600); T[x] += Math.exp(-d * d / 800); }
  const mean = T.reduce((s, v) => s + v, 0) / 1200; for (let x = 0; x < 1200; x++) T[x] -= mean;
  const fold = f => mod(1200 * Math.log2(f / REFERENCE_A4) + 900, 1200);   // cents above C
  // states
  const start = tonicOfKey(key);
  const names = [key, ...keys]; const offs = names.map(k => mod(tonicOfKey(k) - start, 12));
  const drifts = []; for (let d = dmin; d <= dmax; d += step) drifts.push(d);
  const ND = drifts.length, NK = offs.length, N = ND * NK;
  const shiftOf = s => mod(drifts[s % ND] + 100 * offs[Math.floor(s / ND)], 1200);
  const shifts = Array.from({ length: N }, (_, s) => Math.round(shiftOf(s)));
  // drift transition cost table
  const dc = new Float64Array(ND);
  for (let i = 0; i < ND; i++) { const D = i * step; dc[i] = Math.min(D * D / (2 * sigma * sigma), J + eps * D); }
  // hops
  const first = samples[0][0], last = samples[samples.length - 1][0];
  const H = Math.floor((last - first) / hop) + 1;
  let delta = new Float64Array(N), next = new Float64Array(N);
  for (let s = 0; s < N; s++) {
    const k = Math.floor(s / ND), d = drifts[s % ND];
    delta[s] = k === 0 && Math.abs(d) <= 100 ? -d * d / (2 * startSigma * startSigma) : -Infinity;
  }
  const back = []; const filtered = [];
  let p = 0;
  const em = new Float64Array(N);
  for (let h = 0; h < H; h++) {
    const lo = first + h * hop, hi = lo + hop;
    const hopSamples = [];
    while (p < samples.length && samples[p][0] < hi) { hopSamples.push(samples[p]); p++; }
    // weights: one vote per note per hop
    const count = new Map();
    for (const [, , t] of hopSamples) if (t >= 0) count.set(t, (count.get(t) || 0) + 1);
    em.fill(0);
    for (const [, f, t] of hopSamples) {
      const w = perNote && t >= 0 ? 1 / count.get(t) : 1;
      const c = Math.round(fold(f));
      for (let s = 0; s < N; s++) em[s] += w * T[mod(c - shifts[s], 1200)];
    }
    // transition (max-plus), full
    const bp = new Int16Array(N);
    for (let s = 0; s < N; s++) {
      const k = Math.floor(s / ND), i = s % ND;
      let best = -Infinity, arg = 0;
      for (let r = 0; r < N; r++) {
        const v = delta[r]; if (v === -Infinity) continue;
        const kr = Math.floor(r / ND), ir = r % ND;
        const c = v - dc[Math.abs(i - ir)] - (kr === k ? 0 : K);
        if (c > best) { best = c; arg = r; }
      }
      next[s] = best + beta * em[s]; bp[s] = arg;
    }
    [delta, next] = [next, delta];
    let mx = -Infinity; for (let s = 0; s < N; s++) mx = Math.max(mx, delta[s]);
    for (let s = 0; s < N; s++) delta[s] -= mx;   // normalise
    back.push(bp);
    // filtered best, and best rival >= 70 cents of drift away
    let b = 0; for (let s = 0; s < N; s++) if (delta[s] > delta[b]) b = s;
    let rival = -Infinity, rs = -1;
    for (let s = 0; s < N; s++) if (Math.abs(drifts[s % ND] - drifts[b % ND]) >= 70 && delta[s] > rival) { rival = delta[s]; rs = s; }
    filtered.push({ t: (lo + hop) / FRAME_RATE, s: b, margin: -rival, rival: rs, n: hopSamples.length });
  }
  const decode = s => ({ key: names[Math.floor(s / ND)], drift: drifts[s % ND] });
  const trace = (h, s) => { const path = new Int32Array(h + 1); path[h] = s; for (let i = h; i > 0; i--) path[i - 1] = back[i][path[i]]; return path; };
  const smooth = trace(H - 1, filtered[H - 1].s);
  return { H, hop, first, filtered, smooth, trace, decode, names, N };
}
```

### report.mjs (Viterbi vs current tracker, per time step)

```js
import { readFileSync } from 'node:fs';
import { run } from './viterbi.mjs';
const opts = JSON.parse(process.argv[2] || '{}');
const t0 = Date.now(); const R = run(opts); console.error('ms', Date.now() - t0);
const lagHops = Math.round(8 / (R.hop / 86.1328125));
const lag = []; for (let h = 0; h < R.H; h++) { const e = Math.min(R.H - 1, h + lagHops); lag.push(R.trace(e, R.filtered[e].s)[h]); }
const cur = s => readFileSync(`current_${s}.csv`, 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
const c05 = cur(0.5), c1 = cur(1);
const near = (rows, t) => { let b = rows[0]; for (const r of rows) if (Math.abs(r[0] - t) < Math.abs(b[0] - t)) b = r; return `${b[2]}@${Math.round(b[1])}`; };
const fmt = s => { const d = R.decode(s); return `${d.key}@${d.drift}`; };
const windows = (process.argv[3] || '0-165').split(',').map(w => w.split('-').map(Number));
const every = Number(process.argv[4] || 1);
console.log('  t(s)  cur0.5     cur1.0     | vit-live   margin  rival     | vit-lag8s  vit-offline');
for (const [a, b] of windows) {
  for (let t = a; t <= b; t += every) {
    const h = R.filtered.findIndex(f => f.t >= t); if (h < 0) break;
    const f = R.filtered[h];
    console.log(`${t.toFixed(1).padStart(6)}  ${near(c05, t).padEnd(10)} ${near(c1, t).padEnd(10)} | ${fmt(f.s).padEnd(10)} ${f.margin.toFixed(1).padStart(6)}  ${(f.rival >= 0 ? fmt(f.rival) : '-').padEnd(9)} | ${fmt(lag[h]).padEnd(10)} ${fmt(R.smooth[h])}`);
  }
  console.log('');
}
```

### truth.mjs (key accuracy vs the ground truth, key-change times)

```js
import { readFileSync } from 'node:fs';
import { run } from './viterbi.mjs';
const T = [[0, '3#'], [13.5, '0'], [33.2, '3#'], [57.0, '0'], [75.8, '3#'], [91.5, '2b'], [94.8, '3#'], [98.0, '2b'], [101.2, '3#']];
const truth = t => { let k = T[0][1]; for (const [a, n] of T) if (t >= a) k = n; return k; };
const segs = T.map(([a, n], i) => [a, i + 1 < T.length ? T[i + 1][0] : 165, n]);
const R = run(JSON.parse(process.argv[2] || '{}'));
const lagH = 35;
const series = { 'vit-live': [], 'vit-lag8s': [], 'vit-offline': [] };
for (let h = 0; h < R.H; h++) {
  const t = R.filtered[h].t, e = Math.min(R.H - 1, h + lagH);
  series['vit-live'].push([t, R.decode(R.filtered[h].s)]);
  series['vit-lag8s'].push([t, R.decode(R.trace(e, R.filtered[e].s)[h])]);
  series['vit-offline'].push([t, R.decode(R.smooth[h])]);
}
for (const s of [0.5, 1, 1.5, 2]) series[`cur${s}`] = readFileSync(`current_${s}.csv`, 'utf8').trim().split('\n').slice(1).map(l => { const [t, d, k] = l.split(','); return [Number(t), { key: k, drift: Number(d) }]; });
const names = Object.keys(series);
console.log('segment            truth | key correct % per readout: ' + names.join(' / '));
const row = (a, b, label) => {
  const cells = names.map(n => { const r = series[n].filter(([t]) => t >= a && t < b); const ok = r.filter(([t, x]) => x.key === truth(t)).length; return (100 * ok / r.length).toFixed(0).padStart(4); });
  return `${label.padEnd(24)}${cells.join('  ')}`;
};
for (const [a, b, n] of segs) console.log(row(a, b, `${a.toFixed(1)}-${b.toFixed(1)} ${n}`));
console.log(row(0, 165, 'whole song'));
console.log(row(87.8, 101.2, 'jazzy 87.8-101.2'));
console.log('\nwrong drift (< -100 or > +30) %, whole song: ' + names.map(n => { const r = series[n].filter(([, x]) => Number.isFinite(x.drift)); return `${n} ${(100 * r.filter(([, x]) => x.drift < -100 || x.drift > 30).length / r.length).toFixed(1)}`; }).join(' | '));
for (const n of ['vit-offline', 'vit-lag8s']) {
  const ch = []; const r = series[n];
  for (let i = 1; i < r.length; i++) if (r[i][1].key !== r[i - 1][1].key) ch.push(`${r[i][0].toFixed(1)} ${r[i - 1][1].key}>${r[i][1].key}`);
  console.log(`\n${n} key changes: ${ch.join(', ')}`);
}
console.log('truth key changes:     ' + T.slice(1).map(([a, n], i) => `${a} ${T[i][1]}>${n}`).join(', '));
```

### sweep.mjs (parameter sweep; wrong-drift % from 60 s, min margin 80–110 s)

```js
import { run } from './viterbi.mjs';
const base = { sigma: 3, J: 8, K: 4, perNote: true };
const sets = [{}, { J: 4 }, { J: 6 }, { J: 16 }, { K: 2 }, { K: 6 }, { K: 8 }, { sigma: 2 }, { sigma: 5 }, { sigma: 8 },
  { perNote: false }, { J: 4, K: 4 }, { J: 16, K: 8 }, { beta: 2 }, { beta: 4 }];
const wrong = d => d < -100 || d > 30;
for (const s of sets) {
  const R = run({ ...base, ...s });
  let nl = 0, ng = 0, no = 0, n = 0, minM = Infinity, at = 0;
  for (let h = 0; h < R.H; h++) {
    const t = R.filtered[h].t; if (t < 60) continue; n++;
    if (wrong(R.decode(R.filtered[h].s).drift)) nl++;
    const e = Math.min(R.H - 1, h + 35);
    if (wrong(R.decode(R.trace(e, R.filtered[e].s)[h]).drift)) ng++;
    if (wrong(R.decode(R.smooth[h]).drift)) no++;
    if (t >= 80 && t <= 110 && R.filtered[h].margin < minM) { minM = R.filtered[h].margin; at = t; }
  }
  const pct = x => (100 * x / n).toFixed(1).padStart(6);
  console.log(`${JSON.stringify(s).padEnd(32)} ${pct(nl)} ${pct(ng)} ${pct(no)} | ${minM.toFixed(1)} (${at.toFixed(1)} s)`);
}
```

### blocks.mjs (median drift and keys per 5 s block for result CSVs)

```js
import { readFileSync } from 'node:fs';
const files = process.argv.slice(2);
const data = files.map(f => readFileSync(f, 'utf8').trim().split('\n').slice(1).map(l => { const [t, d, k] = l.split(','); return [Number(t), Number(d), k]; }));
const med = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
for (let a = 0; a < 165; a += 5) {
  const cells = data.map(rows => {
    const r = rows.filter(x => x[0] >= a && x[0] < a + 5);
    const keys = {}; r.forEach(x => keys[x[2]] = (keys[x[2]] || 0) + 1);
    const k = Object.entries(keys).sort((p, q) => q[1] - p[1]).map(e => e[0]).join('/');
    return `${String(Math.round(med(r.map(x => x[1])))).padStart(5)} ${k.padEnd(8)}`;
  });
  console.log(`${String(a).padStart(3)}-${String(a + 5).padEnd(3)}` + cells.join(''));
}
```

### pcs.mjs (pitch classes of detected notes per span, one vote per SORT track; arg: drift)

```js
import { readFileSync } from 'node:fs';
const S = JSON.parse(readFileSync('samples.json'));
const names = 'C C# D D# E F F# G G# A A# B'.split(' ');
const FR = 86.1328125, drift = Number(process.argv[2] || -35);
for (const [a, b, lab] of [[14, 27, 'rec 14-27'], [27, 33.2, 'rec 27-33.2'], [57, 70, 'rec 57-70'], [70, 75.8, 'rec 70-75.8'], [51, 57, 'rec 51-57']]) {
  const notes = new Map();
  for (const [f, hz, t] of S) { const s = f / FR; if (s < a || s >= b) continue; const k = t >= 0 ? t : `x${f}`; (notes.get(k) || notes.set(k, []).get(k)).push(hz); }
  const h = new Array(12).fill(0); let n = 0;
  for (const hzs of notes.values()) { const m = hzs.reduce((x, y) => x + y) / hzs.length; const pc = ((Math.round((1200 * Math.log2(m / 440) - drift) / 100) + 9) % 12 + 12) % 12; h[pc]++; n++; }
  const sc = { '3#': [9, 11, 1, 2, 4, 6, 8], '0': [0, 2, 4, 5, 7, 9, 11], '2b': [10, 0, 2, 3, 5, 7, 9] };
  const fit = Object.entries(sc).map(([k, s]) => `${k} ${Math.round(100 * s.reduce((x, p) => x + h[p], 0) / n)}%`).join(' ');
  console.log(`${lab.padEnd(14)} notes ${String(n).padStart(4)} | in scale: ${fit} | ` + h.map((v, i) => [names[i], Math.round(100 * v / n)]).filter(x => x[1] >= 3).sort((p, q) => q[1] - p[1]).map(x => x.join('')).join(' '));
}
```

### midi.py (key signatures and pitch classes per 5 s from a MIDI file; `python3 -I midi.py file.mid`)

```python
import sys,struct
d=open(sys.argv[1],'rb').read()
def vlq(d,i):
    v=0
    while True:
        b=d[i]; i+=1; v=(v<<7)|(b&0x7f)
        if b<0x80: return v,i
assert d[:4]==b'MThd'; fmt,ntr,div=struct.unpack('>HHH',d[8:14]); i=14
tempos=[];keys=[];notes=[]
for tr in range(ntr):
    assert d[i:i+4]==b'MTrk'; ln=struct.unpack('>I',d[i+4:i+8])[0]; j=i+8; end=j+ln; t=0; rs=None; name=''
    while j<end:
        dt,j=vlq(d,j); t+=dt; st=d[j]
        if st==0xFF:
            ty=d[j+1]; l,k=vlq(d,j+2); data=d[k:k+l]; j=k+l
            if ty==0x51: tempos.append((t,int.from_bytes(data,'big')))
            if ty==0x59: sf=data[0]-256 if data[0]>127 else data[0]; keys.append((t,sf,data[1]))
            if ty==0x03: name=data.decode('latin1')
        elif st in (0xF0,0xF7): l,k=vlq(d,j+1); j=k+l
        else:
            if st&0x80: rs=st; j+=1
            ty=rs&0xF0
            if ty in (0xC0,0xD0): j+=1
            else:
                a,b=d[j],d[j+1]; j+=2
                if ty==0x90 and b>0: notes.append((t,a,tr))
    i=end
tempos.sort()
def sec(tick):
    s=0;last=0;tp=500000
    for tt,v in tempos:
        if tt>=tick: break
        s+=(tt-last)*tp/div/1e6; last=tt; tp=v
    return s+(tick-last)*tp/div/1e6
print('div',div,'tempos',[(round(sec(t),1),round(6e7/v,1)) for t,v in tempos][:20])
print('keys',[(round(sec(t),1),sf,mi) for t,sf,mi in keys])
names='C C# D D# E F F# G G# A A# B'.split()
import collections
end=max(sec(t) for t,_,_ in notes)
for a in range(0,int(end)+5,5):
    h=collections.Counter(names[n%12] for t,n,_ in notes if a<=sec(t)<a+5)
    print(f"{a:4d}", " ".join(f"{k}{v}" for k,v in sorted(h.items(),key=lambda x:-x[1])))
```
