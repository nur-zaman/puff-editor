# Timeline UI: build it ourselves or use a library?

Research for issue #6 (part of map #1). Checked 2026-12-21 against npm registry metadata (`npm view`), GitHub repos and issue trackers, and library source.

## Short answer

**Build the timeline ourselves**, as React DOM for the editable lanes plus `<canvas>` for the dense read-only lanes (lip-sync cues, waveforms). **Don't adopt a timeline component library.** At most, borrow `dnd-timeline`'s ideas, or use it as a thin headless drag/resize layer.

For waveforms, **compute peaks on the server with ffmpeg**, which the server already runs, cache them next to the media, and **draw them ourselves on canvas** in the shared timeline coordinate system. wavesurfer.js (BSD-3, actively maintained) is the fallback if we want a ready renderer, but it owns its own scroll and zoom container, which fights a multi-lane timeline that must scroll and zoom as one.

Reasons:

1. **No candidate fits our data model and scale together.** The one full "timeline editor" component for React (`@xzdarcy/react-timeline-editor`) virtualizes rows, not items. Every action in a row is rendered as a DOM node. Its own tracker has an unanswered question on exactly this ("actions is a large array for a row, how to render them efficiently?"). It also brings its own playback engine and data shape, which we would have to wrap around our Episode JSON and undo/redo.
2. **The alternatives are the wrong shape.** Some are calendar or date schedulers (`react-calendar-timeline`, beta-only for React 19). Some are full video-editor stacks under source-available licenses, not OSI ones (Twick, DesignCombo/OpenVideo). One is a canvas keyframe control with no React layer and no release since 2024 (`animation-timeline-js`).
3. **The hard parts are ours anyway.** Our lane types (markers, ranges with blend edges, Pose switches with cut or crossfade, read-only lip-sync), frame snapping at 30 fps, Episode-JSON undo/redo and keyboard shortcuts are domain logic that no library supplies. What a library does supply (a ruler, a playhead, drag/resize) is the small part.
4. **Scale is manageable if the split is right.** User-placed items (Motions, Expression ranges, Pose switches, Mute-mouth, Background and Overlay clips) number in the hundreds per Episode, which is fine as DOM with horizontal windowing. The thousands-of-items lanes are the read-only lip-sync cues (Rhubarb outputs many cues per second, so roughly 10^4 per Avatar for 30 minutes) and waveforms. Those belong on canvas, which no React timeline library gives us anyway.

## Comparison

| Option | What it is | License | Latest release | React 19 | Items at scale | Fit |
|---|---|---|---|---|---|---|
| [@xzdarcy/react-timeline-editor](https://github.com/xzdarcy/react-timeline-editor) | Full timeline editor component + playback engine | MIT (engine pkg ISC) | 1.0.0, 2026-01-25; last commit 2026-12-06 | peer `react >=18` (accepts 19); depends on `react-virtualized ^9.22.3` (9.22.6 allows 19) | Rows virtualized; **all actions in a row rendered as DOM** | Medium-low: close in features, wrong at scale, opinionated data/engine |
| [dnd-timeline](https://github.com/samuelarbibe/dnd-timeline) | Headless hooks (`useTimelineContext`, `useRow`, `useItem`) on dnd-kit | MIT | 3.1.1, 2026-05-16 | no React peer declared; built on `@dnd-kit/core` 6.x (`react >=16.8`) | "Virtual" and "Performance" examples with your own virtualizer | Best of the libraries, but only the drag/resize slice |
| [animation-timeline-js](https://github.com/ievgennaida/js-animation-timeline-control) | Canvas keyframe timeline, no deps, no React | MIT | 2.3.5, 2024-07-21 (repo last pushed then) | n/a (vanilla) | Canvas with area virtualization | Low: keyframes, not ranges; stale |
| [react-calendar-timeline](https://github.com/namespace-ee/react-calendar-timeline) | Date/calendar scheduler | MIT | `latest` tag is 0.30.0-beta.4; newest beta 0.30.0-beta.19 (2026-07-24) | peer `^18 \|\| ^19.0.0-rc-…` | DOM | Low: date-based, beta only |
| [Twick](https://github.com/ncounterspecialist/twick) (`@twick/timeline`) | Video editor SDK | Sustainable Use License v1.0 (source-available) | 0.15.31, 2026-05-07 | – | – | Low: non-OSI license, depends on `posthog-js` (telemetry), pre-1.0 |
| [DesignCombo/OpenVideo](https://github.com/designcombo/react-video-editor) (`@designcombo/timeline`) | Canvas (fabric.js) video timeline | Repo: OpenVideo two-tier license; npm package has no license field | 5.5.8, 2025-12-05 | – | Canvas | Low: license unclear for the package, tied to their editor state |
| **Build ourselves** | React DOM lanes + canvas dense lanes | ours | – | yes | We choose: windowed DOM for edits, canvas for 10^4 cues | High |

Waveform rendering:

| Option | License | Latest release | Notes |
|---|---|---|---|
| [wavesurfer.js](https://github.com/katspaugh/wavesurfer.js) + [@wavesurfer/react](https://github.com/katspaugh/wavesurfer-react) | BSD-3-Clause | 8.1.2, 2026-12-09; react 1.0.14 (peer `react ^18.2.0 \|\| ^19.0.0`) | Accepts precomputed `peaks` + `duration`; lazy-renders visible canvases (fix for >3 h files, #3696). Owns its own scroll/zoom wrapper. |
| [peaks.js](https://codeberg.org/chrisn/peaks.js) (BBC) | **LGPL-3.0** | 4.0.0, 2025-08-30 | Needs Konva + `waveform-data` (also LGPL-3.0); 91 open issues on the GitHub mirror. |
| [audiowaveform](https://github.com/bbc/audiowaveform) (BBC CLI) | **GPL-3.0** | repo last pushed 2025-08-24 | Server-side peak generator; an extra native binary to ship. |
| **ffmpeg on our server + our own canvas lane** | ffmpeg (already a dependency) | – | Decode mono low-rate PCM, reduce to min/max per bucket, cache as JSON/binary next to media. One coordinate system with the rest of the timeline. |

## Details

### @xzdarcy/react-timeline-editor

- npm: `@xzdarcy/react-timeline-editor@1.0.0`, MIT, peer `react >=18.0.0`, `react-dom >=18.0.0`. Dependencies are `interactjs`, `react-virtualized ^9.22.3` and `@xzdarcy/timeline-engine` (ISC). Source: `npm view @xzdarcy/react-timeline-editor`; [packages/timeline/package.json](https://github.com/xzdarcy/react-timeline-editor/blob/HEAD/packages/timeline/package.json).
- Maintenance: there was a long gap from v0.1.9 (2023-03-05) to v1.0.0 (2026-01-25) ([releases](https://github.com/xzdarcy/react-timeline-editor/releases)). The latest commit, "fix: stabilize timeline edits and playback" (PR #76), landed 2026-12-06 ([commits](https://github.com/xzdarcy/react-timeline-editor/commits)). 42 open issues and about 800 stars (`gh api repos/xzdarcy/react-timeline-editor`). Undo/redo and multi-select are still open feature requests ([#73](https://github.com/xzdarcy/react-timeline-editor/issues/73), [#74](https://github.com/xzdarcy/react-timeline-editor/issues/74)).
- React 19: the peer range accepts 19. `react-virtualized` 9.22.6 (2025-01-20) added `^19.0.0` to its peers, but 9.22.3 to 9.22.5 did not (`npm view react-virtualized@9 peerDependencies`). There is an old peer-conflict report ([#33](https://github.com/xzdarcy/react-timeline-editor/issues/33)) and a Vite + TS import error from react-virtualized ([#39](https://github.com/xzdarcy/react-timeline-editor/issues/39), [#55](https://github.com/xzdarcy/react-timeline-editor/issues/55)).
- Performance: [edit_area.tsx](https://github.com/xzdarcy/react-timeline-editor/blob/HEAD/packages/timeline/src/components/edit_area/edit_area.tsx) uses a react-virtualized `Grid` with `overscanRowCount={10}`, `overscanColumnCount={0}`, so it virtualizes rows. But [edit_row.tsx](https://github.com/xzdarcy/react-timeline-editor/blob/HEAD/packages/timeline/src/components/edit_area/edit_row.tsx) does `(rowData?.actions || []).map(action => <EditAction …/>)`, so every action in a row is a DOM node with an interact.js handler. The open question [#46](https://github.com/xzdarcy/react-timeline-editor/issues/46) ("actions is a large array for a row, how to render them efficiently?") has no answer. Also open: an external data update causes "Invalid offset NaN" ([#66](https://github.com/xzdarcy/react-timeline-editor/issues/66)), dragging fast to the left makes start > end ([#37](https://github.com/xzdarcy/react-timeline-editor/issues/37)), and `onActionMoveEnd` returning false does not prevent `onChange` ([#42](https://github.com/xzdarcy/react-timeline-editor/issues/42)). We would hit all three, since our state lives in Episode JSON with undo/redo.

### dnd-timeline

- npm: `dnd-timeline@3.1.1` (2026-05-16), MIT. Dependencies are `@dnd-kit/core ^6.1.0`, `@dnd-kit/utilities` and `resize-observer-polyfill`. It declares no `peerDependencies`; the README says "The library requires a single peer-dependency: react" ([README](https://github.com/samuelarbibe/dnd-timeline)). `@dnd-kit/core@6.3.1` has peer `react >=16.8.0` (`npm view @dnd-kit/core`).
- Headless and hook-based. The README says intermediate drag states use CSS transforms with "0 re-renders". It has [Virtual](https://dnd-timeline-virtual.vercel.app/) and [Performance](https://dnd-timeline-performance.vercel.app) examples that pair it with your own virtualizer ([README](https://github.com/samuelarbibe/dnd-timeline)).
- 5 open issues, about 250 stars, last push 2026-08-24 (`gh api repos/samuelarbibe/dnd-timeline`).
- Verdict: if we want help with pointer drag/resize, this is the only library that does not dictate rendering or data. It gives no ruler, playhead, snapping-to-frames, canvas lanes or shortcuts, so most of the work stays ours. It is optional; plain pointer events plus `setPointerCapture` would do as well.

### animation-timeline-js

- MIT, no dependencies, canvas-rendered keyframe control with "Area virtualization", snap, zoom and keyboard support ([README](https://github.com/ievgennaida/js-animation-timeline-control)). Last release 2.3.5 on 2024-07-21, and the repo was last pushed the same day. It models keyframes, not ranges, and has no React binding. It is a useful reference for canvas virtualization but not something to depend on.

### react-calendar-timeline

- A date-based resource scheduler. The `latest` dist-tag is still a beta (0.30.0-beta.4) and the newest beta is 0.30.0-beta.19 (2026-07-24). Peers are `react ^18 || ^19.0.0-rc-…`, plus `dayjs` and a pinned `interactjs` (`npm view react-calendar-timeline`). The model doesn't fit (calendar time, not frames), and there is no stable React 19 release.

### Twick and DesignCombo/OpenVideo

- Twick's [LICENSE.md](https://github.com/ncounterspecialist/twick/blob/main/LICENSE.md) is the "Sustainable Use License v1.0": source-available, with restrictions on hosted or SaaS use. `@twick/timeline@0.15.31` depends on `posthog-js` (`npm view @twick/timeline dependencies`).
- DesignCombo's [react-video-editor LICENSE](https://github.com/designcombo/react-video-editor/blob/main/LICENSE) is the "OpenVideo License": free for individuals and companies of up to 3 employees, company licence otherwise. The `@designcombo/timeline` npm package declares no license field and depends on fabric.js (`npm view @designcombo/timeline`).
- Both are whole editor stacks with their own state models. Adopting one means adopting their Episode model. Not a fit for a "change freely" MIT-based app (see ADR 0001).

### Waveforms

- wavesurfer.js 8.1.2 (2026-12-09), BSD-3-Clause, about 10.5k stars, 13 open issues (`npm view wavesurfer.js`; `gh api repos/katspaugh/wavesurfer.js`). Options include `peaks?: Array<Float32Array | number[]>` ("Pre-computed audio data") and `duration?` ([src/wavesurfer.ts](https://github.com/katspaugh/wavesurfer.js/blob/main/src/wavesurfer.ts)). The renderer lazy-renders only the visible range ([src/renderer.ts](https://github.com/katspaugh/wavesurfer.js/blob/main/src/renderer.ts)). This followed [#3696](https://github.com/katspaugh/wavesurfer.js/issues/3696): ">3 hours with peak data … too many canvas elements … renderer crash", fixed via PRs [#3700](https://github.com/katspaugh/wavesurfer.js/pull/3700) and [#3711](https://github.com/katspaugh/wavesurfer.js/pull/3711). An older report, "Regions Plugin: Large files have animation lag", is [#2584](https://github.com/katspaugh/wavesurfer.js/issues/2584). `@wavesurfer/react@1.0.14` has peer `react ^18.2.0 || ^19.0.0`.
  - Caveat: each wavesurfer instance renders into its own scroll container with its own `minPxPerSec` zoom. Several speaker lanes plus our item lanes must share one horizontal scroll, zoom and playhead, so we would have to disable its scroll and drive it externally. At that point drawing min/max bars on a canvas ourselves is less code.
- peaks.js 4.0.0 (2025-08-30) is **LGPL-3.0**, needs `konva` and `waveform-data` (also LGPL-3.0), and has moved to [Codeberg](https://codeberg.org/chrisn/peaks.js). Its GitHub mirror shows 91 open issues (`npm view peaks.js`; `gh api repos/bbc/peaks.js`).
- audiowaveform (BBC) is a **GPL-3.0** C++ CLI ([repo](https://github.com/bbc/audiowaveform)). It works as a separate process, but it's another native binary to install. ffmpeg is already a server dependency (see `docs/product-decisions.md`).
- Suggested approach (design, not a sourced claim): the server runs ffmpeg once per Speaker track to get mono low-rate PCM, reduces it to min/max per fixed bucket (for example 100 per second, about 180k pairs for 30 minutes), and caches the result next to the media. The client keeps a few zoom levels and draws only the visible window on canvas.

## Suggested shape of our own timeline (input for the build tickets)

- One timeline model in frames (integers at 30 fps). Pixel position is `frame * pxPerFrame - scrollX`. All lanes share one scroll, zoom and playhead.
- Editable lanes (Motion markers, Expression, Pose, Mute-mouth, Background, Overlay): React DOM. Render only items that intersect the visible window plus overscan. Drag and resize with pointer events (or dnd-timeline). Snap to frames, playhead and neighbouring edges. Commit to Episode JSON on pointer-up only, as a single undo step.
- Dense read-only lanes (lip-sync cues, waveforms): one `<canvas>` per lane, redrawn on scroll or zoom from cached arrays.
- Playhead: a single absolutely positioned element moved by `requestAnimationFrame` from the audio clock, so it never re-renders React each frame.
- Keyboard: one shortcut map at the timeline root (J/K/L, frame step, split, delete, zoom).
