# Take normalisation — plan

*Draft for review, 2026-12-24. Branch: `Apply-gain-before-storing/playing`.*

A user switch that plays and exports a recorded take with a gain that puts its highest sample peak
at **−2 dBFS**. The raw recording is never changed, so the switch can be flipped at any time.

A second switch adds a **look-ahead peak limiter**, so that a few short peaks (claps, rhythmic or
incidental) no longer decide the gain for the whole take: the voices are raised further and the
peaks above them are turned down (see §3).

---

## 1. Decisions taken

| # | Decision |
|---|---|
| 1 | The gain is a **user switch**, which can be flipped at any time: while recording, paused, stopped, during playback. |
| 2 | Playback stays on the **media element** (`<audio>`), not Web Audio, so `setSinkId` (the output-device menu) and the iOS behaviour stay as they are. |
| 3 | The take is recorded as a **raw 24-bit WAV**, never rewritten. |
| 4 | Normalised playback comes from a **separate 16-bit WAV copy**, swapped in through `audio.src`. 16 bits is enough for listening and saves memory. |
| 5 | Export is **16-bit FLAC**, made from the raw 24-bit WAV, with the gain applied (if the switch is on) and TPDF dither. |
| 6 | Only **recorded takes** get the switch; opened files play as they are. |
| 7 | The analysis is unchanged: a take's charts come from the peaks collected live, never from the file, so "review = what live showed" still holds. |
| 8 | An optional **limiter switch** (only active when normalisation is on): the gain is set from the voice level instead of the highest peak, and a look-ahead limiter keeps the peaks at −2 dBFS. A peak limiter, not a transient shaper. |
| 9 | The voice level **leaves out claps by their sound**: 10 ms blocks with much energy above 3 kHz are clap, and P_voice is taken from the other blocks. The recorder works out P_max and P_voice while recording, so they are ready at stop. |

### Alternatives rejected

| Alternative | Why not |
|---|---|
| Web Audio `GainNode` for playback | Breaks `audio.setSinkId` (needs `AudioContext.setSinkId`, which Firefox lacks); iOS media-element routing through Web Audio is unreliable; an element cannot be un-routed. |
| Normalise the WAV in place at stop | Lossy and irreversible, so it doesn't work with a switch; a paused take would play unnormalised. |
| Encode FLAC while recording | Pausing (a playable file that can still be appended to) is fragile with FLAC frame numbering; adds CPU next to the model (dropout history); no seek table for a stream of unknown length; a normalised copy then needs decode + encode. A 24-bit FLAC would also only be about the size of today's 16-bit WAV, because the lowest bits of a microphone signal are noise. |
| Store the raw file as 16-bit | A quiet take scaled up raises its rounding noise with it; 24-bit keeps the precision the gain needs. |
| Transient shaper against claps | Acts on the shape of the signal (attack), not on level: it also softens sung onsets and consonants everywhere, and cannot be aimed at "keep peaks under −2 dBFS". |
| Voice level from a percentile of all blocks | Silences between songs pull it down, and rhythmic clapping can fill more than the top percent of blocks. |
| Voice level from a time budget alone (level exceeded for T in total) | No single T fits: leaving out the claps needs T longer than their total time (0.05–0.1 s for ~15 claps, seconds for a song of clapping), while leaving loud singing alone needs T ≈ 20 ms. T = 1 s compressed the singing of a take without claps by up to 3.9 dB. |
| Voice level from the level held for some time | Sung peaks are as short as claps at 10 ms resolution: in a take without claps the highest peak was not held for even 20 ms. |
| A histogram of block peaks in the recorder | Not needed once P_voice comes from non-clap blocks: a few numbers suffice. |

---

## 2. Design

### Gain

Without the limiter (plain peak normalisation):

```
peak = max |sample| over all channels, of the whole take so far   (linear, 0..1)
gain = 10^(-2/20) / peak  ≈ 0.794 / peak
```

With the limiter the gain comes from the voice level; see §3.

- One peak over all channels keeps the stereo balance.
- **Silence** (peak ≈ 0): cap the gain (e.g. +30 dB) or apply none.
- **Clipped** take (peak = 1): gain is −2 dB, which is correct.
- Sample peak, not true peak; −2 dB leaves room for overshoot between samples if the file is later converted to a lossy format, and for the dither.

### Recording (raw 24-bit WAV)

- `toInt16` in `js/live-session.js` becomes 24-bit: clip to ±1, scale to ±8388607, pack 3 bytes
  per sample (little-endian) and transfer the packed buffer to the recorder worker.
- The recorder worker writes a WAV header with 24 bits per sample, `channels * 3` bytes per frame and
  `rate * channels * 3` bytes per second; frames = data bytes / (3 · channels).
- It works out the levels of the take as it records (see §3), reset on `START`, returned with
  `PAUSE` and `FINISH`: `peak` (P_max) and `voice` (P_voice), both linear. The take keeps running
  through pauses, so a paused take has the levels so far.
- Sample rate and channel count stay those of the device, as now.
- Size at 48 kHz stereo: about **17 MB/min** (about 500 MB for 30 minutes).

### Normalised playback copy (16-bit WAV)

- File `take-<id>-norm.wav` in OPFS next to the raw take (the existing stale-file sweep removes it,
  as it starts with `take-`).
- Made by the recorder worker on a `NORMALISE` request: read the raw file in blocks, apply gain,
  the limiter if that switch is on, TPDF dither, round to 16 bits, write.
- One copy at a time: changing the limiter switch makes the copy again (a second or two).
- Made only when it is needed: at stop or pause if the switch is on, or at the first toggle. Takes
  where the switch is never used cost no extra disk or time.
- A **paused** take: the peak can still rise after resuming, so the copy cannot be extended. On
  resume it is deleted, and made again at the next pause or stop if the switch is on.
- Before making it, check `navigator.storage.estimate()`; if there is no room, keep raw playback
  and tell the user.
- Size at 48 kHz stereo: about **11.5 MB/min**.

### Switch and playback

- Flipping the switch: remember `currentTime`, paused state and `playbackRate`; set `audio.src` to the
  other file's URL; restore them on `loadedmetadata`. Mid-playback there is a short gap of a few tens of ms.
- The `emptied` / `loadedmetadata` / `play` listeners in `pitch_monitor.js` (title, Media Session,
  playhead, download name) must not treat the swap as a new recording being loaded.
- The switch resets each session, like the other controls (the app saves no settings).
- The level meter keeps showing the raw microphone level; the applied gain could be shown next to it.

### Export (16-bit FLAC)

- The FLAC worker reads the **raw 24-bit WAV** (not the playback copy), so the gain touches the
  24-bit data once.
- `ENCODE` gets a `gain` (1 when the switch is off) and whether to limit. Per sample: unpack 3 bytes
  → × gain → limiter (if on) → TPDF dither (±1 LSB at 16 bits) → round → clip → 16-bit, fed to libFLAC
  at 16 bits per sample.
- The 16-bit-only header check (`worker/flac-worker.js:29`) accepts 24-bit input.
- `take.flac` becomes one cached FLAC per switch state (off / normalised / normalised + limited), so
  toggling back does not encode again.
- Size: roughly 5–7 MB/min.

### Storage at 48 kHz stereo

| | per minute | 30 minutes |
|---|---|---|
| Raw 24-bit WAV | ~17 MB | ~500 MB |
| + 16-bit playback copy (only if used) | ~11.5 MB | ~350 MB |
| + exported FLAC (only if made) | ~5–7 MB | ~150–200 MB |

---

## 3. Limiter

### Why a limiter

A few claps can sit 10 dB or more above the singing in a raw take. With plain peak normalisation
they set the gain, so the voices stay quiet. A limiter only acts above a threshold: the singing passes
untouched and each clap is turned down for a few tens of ms, which the clap itself largely masks.

Both the playback copy and the export are made after recording, from the whole file, so the
look-ahead costs nothing and nothing ever passes the ceiling.

### Choosing the gain

All levels are relative to the take itself, so the recording level does not need to be known.

```
For every 10 ms block (rate / 100 frames, all channels):
  peak  = highest |sample|                                   → dBFS
  share = energy above 3 kHz / total energy                  (2nd-order high-pass, on the channel sum)
  clap  = share > 0.10, in this block or in the 2 blocks on either side

P_max   = highest sample peak of the take
P_voice = the level the non-clap blocks exceed for 20 ms in total (the 3rd-highest non-clap block peak)
G       = −2 dB − max(P_voice, P_max − GR_max)        GR_max = 10 dB, G capped at +30 dB
```

Why each part:

- **High-frequency share, not level.** Sung peaks have 0–2 % of their energy above 3 kHz, claps
  16–58 % (measured, see below). It recognises a clap by its sound, so it works for any number of
  claps; a level-only rule cannot tell a clap from a loud sung note.
- **Threshold 10 %.** 5 % and 10 % gave the same result; 20 % missed a clap.
- **±2 blocks.** The decay of a clap, and a block where its attack falls on the boundary, can have
  a lower share but are still clap.
- **A 20 ms budget instead of the single highest block.** Low bangs (a bumped microphone stand, a
  stamp) have little energy above 3 kHz and so count as voice; the 3rd-highest block ignores one or
  two of them, at the cost of at most a few tenths of a dB of limiting on the loudest singing.
- Blocks marked clap that stay below P_voice (quiet blocks, sibilants) change nothing.
- Nothing depends on the sample rate: the edge is 3 kHz and the blocks 10 ms at any rate. Downsampling
  (the test files were 48 → 32 kHz) only removes energy above 16 kHz, so it lowers a clap's share a
  little at most.

What the rule does with other sounds (typical values, not measured):

- Unaccompanied choir, or with piano, guitar or bass: well below 10 % above 3 kHz.
- Loud brass, bright strings, distorted guitar, synthesizers: can exceed 10 % and be marked clap; they
  are then limited rather than counted in P_voice (bounded by GR_max). Trained soloists have a
  "singer's formant" at 2.5–3.5 kHz, close to the edge.
- If that matters, add an **onset condition**: clap only when the energy above 3 kHz also rises by more
  than ~15 dB against 50 ms before (sustained sounds do not do that), and/or move the edge to 4–5 kHz.

- The **limiter ceiling is fixed at −2 dBFS**; only G depends on the take.
- **GR_max** is a setting: the most the limiter may turn anything down. The actual largest reduction
  is `G − G_peak`, where `G_peak = −2 − P_max` is plain peak normalisation; it reaches GR_max only when
  the peaks stand out above the voices by more than GR_max.
- Without claps P_max is close to P_voice, so the result is close to plain normalisation.
- Clapping so dense that clap-marked blocks no longer cover it is bounded by GR_max.
- A take of near silence only gets the +30 dB cap, so it is not raised into amplified noise.

Example (raw take): P_max = −8 dBFS (a clap), P_voice = −20 dBFS. G_peak = +6 dB;
G = −2 − max(−20, −18) = +16 dB; the clap is reduced by 10 dB, the voices land near −4 dBFS.

### Limiter timing

| Parameter | Value | Note |
|---|---|---|
| Ceiling | −2 dBFS sample peak | same target as normalisation |
| Look-ahead / attack | 5 ms ramp before the peak | backward masking hides it; < 1 ms would distort |
| Release, fast stage | 50 ms time constant | recovers quickly after a single clap |
| Release, slow stage | attack 150 ms, release 400 ms | only builds up when the reduction lasts (loud singing, long clapping), against pumping |
| Gain curve | worked out on 0.5 ms blocks, interpolated per sample | never above what each sample needs |

Gain reduction = max(fast stage, slow stage). The values are starting points, to be tuned by ear on raw
takes recorded with the app.

### Implementation

- The recorder worker measures the levels while recording: per sample the high-pass filter (about
  5 multiplications and 4 additions) and two energy sums; per block the peak, the share, a delay of
  2 blocks to look around each block, and the three highest non-clap peaks so far. About 0.5 million
  operations per second of audio at 48 kHz, under 0.1 % of a core, in a worker that is otherwise idle;
  nothing is added to stopping.
- One shared module (e.g. `worker/take-gain.js`) with the gain choice from P_max and P_voice, the limiter,
  dither and 16-bit conversion, used by the recorder worker (playback copy) and the FLAC worker
  (export), so both give the same result.
- The limiter runs streaming over the blocks of the raw file, with the look-ahead as a delay of a few
  ms; no second pass is needed, as the levels are known from the recording.

### Measurements so far (prototype: `scripts/take_gain_prototype.py`, 2026-12-24; needs numpy, scipy, soundfile)

Both files had been compressed, peak-normalised to −2.0 dBFS and downsampled from 48 to 32 kHz before,
so the claps stand out less than in a raw take: the gains are a lower bound.

With the rule above:

| File | P_max | P_voice | G | Max reduction | Reduction > 0.5 dB |
|---|---|---|---|---|---|
| `sing_opname.flac` (4:47, rhythmic claps 209–275 s) | −2.0 dBFS (clap) | −4.4 dBFS | +2.4 dB | 2.4 dB | 0.3 s |
| `kerstmis_stukjes2.flac` (4:19, no claps) | −2.0 dBFS (singing) | −2.2 dBFS | +0.2 dB | 0.1 dB | 0 s |

- `sing_opname`: exactly 5 clap blocks lie above P_voice (213.7, 218.0, 222.3, 244.3, 270.7 s); the
  limiter acts only there.
- `kerstmis_stukjes2`: its loudest peaks are sung (187–194 s, no energy above 3 kHz); the result is
  practically plain peak normalisation.

Earlier rule, for comparison (time budget T = 1 s over all blocks): P_voice −5.9 dBFS and G +3.9 dB in
both files, which compressed the singing of `kerstmis_stukjes2` by up to 3.9 dB. P_voice by budget:

| T | 0.01 s | 0.02 s | 0.05 s | 0.1 s | 0.2 s | 0.5 s | 1 s |
|---|---|---|---|---|---|---|---|
| `sing_opname` | −2.1 | −2.9 | −4.1 | −4.6 | −5.0 | −5.5 | −5.9 |
| `kerstmis_stukjes2` | −2.1 | −2.2 | −3.2 | −3.7 | −4.3 | −5.3 | −5.9 |

---

## 4. Changes per file

| File | Change |
|---|---|
| `js/live-session.js` | 24-bit packing instead of `toInt16`. |
| `worker/recorder-worker.js` | 24-bit header and frame arithmetic; level measurement while recording (high-pass, block peak and share, clap marking, P_max and P_voice); both in `PAUSE`/`FINISH` replies; `NORMALISE` request (with or without limiter) writing the 16-bit copy; the copy deleted on `RESUME`/`DISCARD`. |
| `worker/take-gain.js` (new) | Gain choice (P_max, P_voice, G), limiter, TPDF dither, 16-bit conversion; shared by both workers. |
| `js/take-recorder.js` | `TakeRecorder.normalise()`; `Take` holds `peak`, `voice`, `gain`, raw and normalised File and URL, and a FLAC per switch state; `removeTakeFiles` deletes the copy too; name constant for the copy. |
| `worker/flac-worker.js` | 24-bit input; gain, limiter, dither and rounding to 16 bits through `take-gain.js`. |
| `pitch_monitor.js` | The two switches (HTML/CSS too); making the copy when needed; swapping `src` while keeping position, play state and speed; FLAC cache per state; listeners safe for the swap. |
| `service-worker.js` | Precache `worker/take-gain.js`. |
| `tests/` | Header and frame arithmetic for 24-bit; clap marking (share threshold, ±2 blocks) and P_voice (3rd-highest non-clap block); G including the GR_max and +30 dB caps; limiter never above the ceiling; 24 → 16 bit conversion (gain, dither range, clipping). |

---

## 5. Still to test

- Playing a 24-bit WAV from a blob URL in the media element on **Safari / iPad** (Chrome and Firefox do).
- The `src` swap mid-playback on iPad (gap, Media Session controls, lock screen).
- Time to make the copy and the FLAC for a 30-minute take.
- OPFS quota on Safari/iOS with a long take plus its copy.
- The limiter on **raw takes recorded with the app** (no compressor): how far claps stand out, and
  checking the 10 % threshold and the 3 kHz edge on unprocessed 48 kHz claps; whether loud
  sibilants get marked; tuning GR_max and the release times by ear.
- Time to make the limited copy and FLAC for a 30-minute take in the browser.
