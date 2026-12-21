# Minimised live view: design and implementation plan

Date: 2026-12-21. Branch: `minimised-view`. Status: implemented 2026-12-21 (`js/mini-mode.js`,
`js/mini-strip.js`, `tests/mini-mode.test.mjs`); checked in headless Chrome, not yet on an iPad.

## Purpose

A very narrow live view, so the conductor can see that the choir has sagged. It should fit in Split View
or Slide Over on iPadOS, and in any small desktop window.

## Design decisions

| Topic | Decision |
|---|---|
| When it switches | The window is below ¼ of the screen height (horizontal strip, full width), or below ¼ of the screen width (vertical strip, full height). |
| Strip thickness | Under 2 cm. If the window is thicker, the strip sits against one edge and the rest stays blank. |
| Vertical strip | The horizontal strip turned 90° anticlockwise: controls at the bottom, values at the top, text reads bottom-to-top. |
| Controls (left or bottom end) | Record/stop toggle, download button after a take (default file name, no name field), microphone, first key, other keys. |
| First key | Lets you pick the starting key. Shows the current detected key once recording starts or the microphone is on. |
| Other keys | Native multi-select on iPadOS. Elsewhere, the existing in-page dropdown. |
| Bars | Two strips, drift above spread. Each is coloured along time by its value, using the chart's green/yellow/red thresholds (`DRIFT_YELLOW`/`DRIFT_RED`, `SPREAD_YELLOW`/`SPREAD_RED` in `constants.js`). |
| Time span | Same seconds per pixel as the big charts (`TIME_SECONDS_PER_PIXEL`, 0.12 s/px), so a longer strip shows more history. No fisheye. |
| Values (right or top end) | Drift and spread, coloured by value. They show the cursor's values while a cursor is set. |
| Cursor | Hover or touch on the strips, the same as on the charts. |
| Extras | None: no level meter, no recording clock. |

Layout of the horizontal strip (the vertical one is the same, turned anticlockwise):

```
[REC][⬇][MIC][Bb][+2] |▓▓▓▓▓▓▓▓▓▓▓▓▒▒▒▒░░░░| drift  -38 ¢
                      |▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▒▒▒| spread  21 ¢
                       older ──────── now
```

### Why native key pickers

In a strip under 2 cm, menus drawn by the page are clipped to the window. Native menus are not:

- **The first key, as a native `<select>`:** the browser or system draws the menu outside the page and
  upright, even when the strip is rotated. On iPadOS it opens as a system popover list.
- **Other keys, as a native `<select multiple>`:** on iPadOS this also opens as a system popover with
  check marks. On desktop browsers it shows as an inline list box, which does not fit, so desktop keeps
  the in-page dropdown and accepts that it may be clipped in a tiny window.
- **Asking for the key on a new recording:** the full view unfolds the starting-key list, which cannot
  fit in the strip. The Record or microphone tap may call `showPicker()` (works in Chromium, likely
  refused by Safari). The fallback is to make the key label pulse until a key is chosen.

## Implementation plan

### 1. Detecting the mode (new `js/mini-mode.js`)

- On `resize` and `orientationchange`, compare `innerHeight` with ¼ of the screen height and `innerWidth`
  with ¼ of the screen width, using the dimensions for the current orientation. On iOS, `screen.width`
  and `screen.height` do not swap when the iPad rotates, so the code takes the minimum and maximum of
  the two and uses `matchMedia('(orientation: …)')`.
- If both sizes are under the threshold, pick the direction by the window's shape.
- A few percent of hysteresis, so dragging the window edge near the threshold does not make the layout
  flicker.
- Set `body.dataset.mini = 'h' | 'v' | ''`. The CSS takes it from there.

### 2. Markup and CSS (`pitch_monitor.html`, `pitch_monitor.css`)

- A new `#mini` container, hidden unless `data-mini` is set. In mini mode the existing
  `.container-fluid` gets `display:none`. Its elements and state stay, so the app's logic is untouched.
- Layout inside `#mini`, as a flex row: `[controls] [bars canvas, flex 1] [values]`. Thickness about
  `1.8cm`. CSS cm are not physical: on iPad 1.8 CSS cm is about 1.4 cm on the glass, so the value may
  need tuning.
- Vertical mode: `#mini` is `position:fixed; width:100vh; height:1.8cm`, turned with
  `transform: rotate(-90deg)` around its bottom-left corner. This places it along the left edge, with
  the controls at the bottom.

### 3. The bars (new `js/mini-strip.js`)

- A small canvas class, not a `TimeChart` subclass: `TimeChart` assumes margins, panels, a fisheye and
  `getBoundingClientRect`. It draws the two bands from `session.ensemble`. Each band is a run of
  filled rectangles, one per key fit, using the colours from `traceColor()` in `js/time-chart.js`.
  Gaps (NaN) stay dark.
- It uses the shared `TimeAxis` from `js/time-axis.js`. The strip calls `axis.setPlotWidth(stripLength)`
  while mini mode is on. The hidden charts do not report a width, because `setPlotWidth` ignores 0. It
  maps time to x linearly over `viewStart..viewEnd`, and draws the playhead and cursor line across both
  bands.
- **Pitfall:** the canvas must be sized from `clientWidth` and `clientHeight`. Under the rotation,
  `getBoundingClientRect` returns the turned box.
- It redraws when the axis changes (subscribe) and through the existing live refresh and
  `showPlayhead()` path.

### 4. Cursor on the strip

- Pointer handlers copied in reduced form from `TimeChart`: a mouse hovers to set `axis.setCursor`, a
  finger scrubs and the cursor holds 3 s after lifting (`TOUCH_CURSOR_HOLD_MS`), a tap or click seeks
  while a file is playing. No panning.
- `offsetX` should already be in the rotated element's own coordinates in Chromium and Safari. Check
  this early. If it fails, compute the position from `clientY` in vertical mode.

### 5. Values

- Move the readout logic in `showPlayhead()` (`pitch_monitor.js`) into one function, `updateReadouts()`,
  that runs on playhead or cursor changes. It uses `axis.cursor ?? axis.playhead`, fills both the
  full-view readouts (`#driftNow`, `#spreadNow`, `#keyNow`) and the mini ones, and sets the mini
  values' colour with `traceColor(DRIFT_YELLOW, DRIFT_RED, drift)` and
  `traceColor(SPREAD_YELLOW, SPREAD_RED, spread)`.
- Cursor values get a light visual mark (an outline or italics), so the conductor can tell them from
  live values.

### 6. Controls

- **Record/stop toggle:** idle starts recording, recording or paused stops (confirmed: a take paused in
  the full view is stopped, not resumed, from the strip). It calls the same functions
  as `#record` (`startSession(true)`) and `#stop` (`stopRecording`). `renderControls()` also updates the
  mini buttons: icons, titles, disabled states.
- **Download:** shown when `#downloadRow` would be. A click runs the existing `#download` handler, which
  uses the default name already in `#downloadName`.
- **Microphone:** stands in for `#micToggle`.
- **First key:** a visible label with a transparent native `<select>` stretched over it. The system
  draws the picker upright and unclipped, even in the rotated strip. The label shows the selected
  starting key when idle, and `ensemble.keyName` at the playhead or cursor while recording or live.
  The select stays in sync with `#key` both ways (dispatch `change` so `updateOtherKeys()` and
  `updateEnsemble()` run).
- **Other keys:** a label such as `+2` or `–`. On iPadOS a transparent `<select multiple>` on top, kept
  in sync with `otherKeyBoxes`. Elsewhere a second Bootstrap dropdown, which may be clipped in tiny
  desktop windows. Detecting iPadOS: touch support (`navigator.maxTouchPoints > 1`) together with
  Safari's Mac user agent.
- **Asking for the key on a new recording:** in mini mode, `askForKey()` does not unfold the list. It
  adds a pulsing outline to the key label until a key is chosen. It also tries `select.showPicker()`
  synchronously inside the record or microphone click handler, before any `await`, while the tap still
  counts as user activation. Wrap it in try/catch: Safari is likely to refuse it.

### 7. Prompts and messages in mini mode

- The "replace the take you never downloaded?" toast would be clipped. In mini mode, use the native
  `confirm()` instead.
- Errors and alerts in mini mode: show the native `alert()`, or a red outline on the strip with the
  message as its `title`. To decide while implementing; it is minor.
- Keyboard shortcuts (R, M, Space) keep working unchanged.

### 8. Files

- New: `js/mini-mode.js`, `js/mini-strip.js`.
- Changed: `pitch_monitor.html`, `pitch_monitor.css`, `pitch_monitor.js` (readouts, `renderControls`,
  `askForKey`, wiring), `service-worker.js` (precache the new modules).
- Not touched: `version.js`.

### 9. Testing

- Desktop Chromium and Firefox: resize the window across both thresholds, in both directions.
- iPadOS Safari as a PWA and in the browser: Split View ⅓, Slide Over, Stage Manager windows. Check the
  rotated touch coordinates, that the native pickers open upright, `confirm()`, and recording across a
  mode switch.
- A loaded file playing in mini mode: the strip follows the playhead, and a tap seeks.
- Unit tests in `tests/` for the threshold, orientation and hysteresis logic, if the existing setup can
  run DOM-free modules.

## Risks to check first

1. iOS `screen` dimensions when the iPad rotates, and in Split View or Slide Over.
2. `offsetX` of pointer events inside a rotated element (Chromium, Firefox, Safari).
3. Whether the transparent-select trick still opens the native picker inside a rotated container on
   iPadOS.

## Settled while implementing

- Errors and warnings in the strip: a round `!` mark at its end (red for an error, yellow for warnings
  only). A tap shows the messages in the system's `alert()` and clears the mark. The page's own alerts
  stay, so they are there when the window grows again.
- Cursor values: italic, with a dotted underline. The cursor line on the bands is dark, the playhead
  light.
- The strip computes a pointer's place from `clientX`/`clientY` and the canvas's turned box, not from
  `offsetX`, so risk 2 does not apply.
- Thickness (changed after the first version, which was 1.8 CSS cm = 68 px): just enough for the
  buttons. That is 41 px, set as `--mini-thickness` in `pitch_monitor.css`: 32 px buttons, 4 px margin
  each side and the 1 px border. This is about 0.8 cm on an iPad, 0.65 cm on an iPad mini and 1.1 cm
  on a 96 ppi monitor. Each band is about 14 px; the values are 1rem.
