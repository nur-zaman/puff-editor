# Puff Editor build spec (full timeline version)

This is the destination of the wayfinder map [Wayfinder map: Puff Editor build spec](https://github.com/nur-zaman/puff-editor/issues/1). Every decision here was settled in one of the map's tickets, linked in each section. Where tickets disagree, the later one wins, and this document states only the final rule. Vocabulary is defined in [`CONTEXT.md`](../CONTEXT.md). The product decisions behind it are in [`product-decisions.md`](product-decisions.md), and the architecture records are in [`adr/`](adr/).

Conventions used throughout:
- **Time** is integer frames at **30 fps**. A range `[start, end)` excludes its end.
- **Reference code** is the upstream clone at `E:\Projects\mesh-studio`. Its engine is in `src/engine/`.
- **Build-time checks** are measurements or tests to make while building. They are not open decisions.

---

## 1. Starting point and app shell

Ticket: [How do the rig editor and the video editor sit together?](https://github.com/nur-zaman/puff-editor/issues/15). ADRs: [0001](adr/0001-one-time-copy-of-mesh-avatar-studio.md), [0002](adr/0002-episodes-reference-the-character-library.md).

- **The first build step** is a one-time copy of mesh-avatar-studio (MIT) into this repo. It has no `upstream` remote. Keep the MIT notice and credit it in the README.
- **Drop from the copy:** `live.html`, `stream.html`, `src/live/`, the live relay server and the MediaPipe dependency.
- **Stack:** the app runs in the browser with a local Node/Vite server. The server runs Rhubarb and ffmpeg, serves the Workspace, holds locks and runs the render queue.
- **One React SPA** with client routes:

  | Route | Page |
  |---|---|
  | `/` | Workspace home |
  | `/library/:characterId` | Character page, including Pose alignment |
  | `/rig/:characterId/:poseId` | the inherited rig editor |
  | `/episode/:episodeId` | the Episode editor |

- **`/render`** is a separate, lean HTML entry with no editor UI in its bundle. The editor opens it in a new tab.
- **Workspace root:** the `PUFF_WORKSPACE` env var, or an argument to `start.bat`. It defaults to `./workspace` beside the app, which is git-ignored. Each server run serves one Workspace, and the home page shows its path. There's no in-app switcher.
- **Home page (`/`):**
  - An Episodes list showing name, length, last edited and a 16:9 or Short badge. Shorts are grouped under their parent.
  - A Library list of Characters, each with a thumbnail of its initial Pose and a Pose count.
  - New Episode and New Character buttons.
  - A render queue status strip that links to `/render`.
  - Opening the app reopens nothing automatically.

### Library and rigging
- **Poses are rigged in place** at `library/characters/<characterId>/poses/<poseId>/`. "New Pose" creates the folder with `source.png` and a draft rig, and the upstream agent pipeline (agent guide, `tools/*.mjs`) is pointed at that folder.
- The rig editor opens Poses **only through the server**. Upstream's folder picker and recent-projects list are removed.
- At setup, the example `my-avatar` is copied into the Library once.
- **Ids are fixed slugs** set at creation, and they are the folder names. Display names live in `character.json` and can be edited.
- **Deleting a Character or Pose** is refused while any Episode uses it, and the refusal lists those Episodes. A reference found missing anyway gets the skip-and-flag behaviour described in §6.
- **"Edit Pose"** in the Episode inspector opens `/rig/...` in a **new tab**. The Episode tab keeps its undo history.
- **Hot-reload:** the server watches the Library. When a Pose's `rig.json` or `built/` changes, it sends a debounced "pose changed" event over SSE. An open Episode reloads that Pose in place, drops its checkpoints (§9) and shows a toast. `episode.json` and undo history don't change.

### Locks and deletion
- **Locks:** opening an Episode or a Pose for editing takes a server-side lock, kept alive by a heartbeat and expiring about 15 s after the tab stops.
  - A second tab opens the file read-only and offers "Open in another tab; take over?". Taking over makes the first tab read-only.
  - The render tab takes no lock.
- **Deleting an Episode** moves `episodes/<id>/` to `<workspace>/.trash/<id>-<timestamp>/`. The home page has a manual "Empty trash" button.
  - Deletion is refused while a Render job for that Episode is queued or running.
  - Shorts made from it are unaffected, because they're self-contained.

---

## 2. On-disk format

Tickets: [What is the Episode project file schema?](https://github.com/nur-zaman/puff-editor/issues/7), plus amendments from [How do automatic behaviors interact with timeline markers?](https://github.com/nur-zaman/puff-editor/issues/8), [How do Pose switches render?](https://github.com/nur-zaman/puff-editor/issues/9), [How does Make short from range cut the timeline?](https://github.com/nur-zaman/puff-editor/issues/13) and [How do Mute-mouth ranges and lip sync regeneration work?](https://github.com/nur-zaman/puff-editor/issues/17).

```
<workspace>/
  library/characters/<characterId>/
    character.json                 display name, poses: [{ id, name, align }]
    poses/<poseId>/                upstream-style rig project (source.png, rig.json, built/…)
  episodes/<episodeId>/
    episode.json
    episode.autosave.json
    media/                         imported files, COPIED in (self-contained)
    cache/{lipsync,loudness,peaks,proxy}/<sha256>[.<settings>].<ext>
    exports/                       finished renders + .jobs/<jobId>/ (§11)
  .trash/
```

- Characters and Poses are **shared by reference** (`characterId` + `poseId`), as recorded in ADR 0002. Fixing a rig changes how old Episodes re-render, and the owner accepted that.
- **Pose alignment** is stored per Pose in `character.json` as `align: { anchor: [x, y] /* Pose image px */, scale }`. The default anchor is bottom-centre `(width/2, height)` with scale 1. It's a Library setting, so it affects every Episode that uses the Pose.
- **Cache entries** are keyed by the media's sha256. An entry is valid if and only if its file exists, so deleting `cache/` is always safe. The cache is never part of undo.
  - Lip sync keys add the Rhubarb version.
  - The lip sync cache holds the **raw, ungated** cues.
  - The loudness cache holds the per-frame loudness of each Speaker track.
  - The peaks cache holds waveform min/max buckets (about 100 per second, plus a few zoom levels).

### `episode.json` (schemaVersion 1)

```jsonc
{
  "schemaVersion": 1,
  "fps": 30,
  "width": 1920, "height": 1080,                 // 1080×1920 for a Short
  "derivedFrom": { "episodeId": "…", "inFrame": 0, "outFrame": 0 },   // optional, informative only
  "behaviorOffsetFrames": 0,                     // a Short sets it to the source in-point (§5)
  "gate": { "bleedMarginDb": 12, "floorOffsetDb": 10, "startFrames": 2, "holdFrames": 9 },
  "media": {
    "m1": { "file": "media/nur.wav", "kind": "audio", "sha256": "…", "durationFrames": 54000 },
    "m3": { "file": "media/intro.mov", "kind": "video", "sha256": "…", "durationFrames": 300,
            "width": 1920, "height": 1080, "proxy": "cache/proxy/<sha>.mp4" }
  },
  "avatars": [{
    "id": "a1", "name": "Host" /* optional: absent means the Character's name */, "characterId": "nur", "initialPoseId": "standing",
    "seed": 12345, "idleMotions": true, "listeningReactions": true,
    "speaker": { "media": "m1", "volumeDb": 0, "noiseFloorDb": -58 /* optional override */ },
    "layout": { "x": 0, "y": 0, "scale": 1, "flip": false },      // places the Pose anchor, output px
    "motions":      [{ "id": "…", "at": 120, "motion": "nod" }],    // at may be < 0 (§12)
    "expressions":  [{ "id": "…", "start": 90, "end": 300, "expr": "smile",
                       "fadeInFrames": 8, "fadeOutFrames": 8, "intensity": 1 }],
    "poseSwitches": [{ "id": "…", "at": 1800, "poseId": "sitting",
                       "transition": "crossfade", "fadeFrames": 15 }],   // or "cut"
    "muteMouth":    [{ "id": "…", "start": 0, "end": 0 }]             // sorted, never overlapping
  }],
  "background": [ /* clip */ ],
  "overlays":   [ [ /* lane 0 clips */ ], [ /* lane 1 draws on top */ ] ]
}
```

- **Episode length** isn't stored. It's derived from the longest Speaker track as `ceil(seconds × 30)`, and clips past the end are cut off at render.
- **Lanes are fixed per Avatar**, not generic tracks.
- **Pose switches are switch points:** a Pose holds until the next switch.
- **Expression ranges** on one Avatar never overlap. The default fade is about 8 frames, and `intensity` runs 0..1.
- **Mute-mouth ranges:** the array stays sorted. Ranges that overlap or touch merge on commit.
- **Motion and expression names** are engine preset keys. An unknown name produces a warning and is skipped.
- **Clips** are `{ id, media, start, end, sourceIn, loop }`.
  - `loop` defaults to true on Background clips and false on Overlay clips, which hold their last frame instead.
  - Overlay clips add `placement: "above" | "behind" | "cutaway"` and, except for cutaways, `box: { x, y, w, h }` in pixels.
  - Within one placement group, a later lane draws on top.
- **The media table** is referenced by id.
  - The "processing" state (a proxy being built) exists only at runtime.
  - A missing proxy is rebuilt on load.
  - WebCodecs decodes only AV1, H.264, HEVC, VP8 and VP9, so other video gets an H.264 proxy at import.
- **Ids** are short random strings, unique within the file. The editor makes them (Avatars, media keys, items); the user never types one (ADR 0008).
- **Avatar `name`** is optional and only for display (ADR 0008). Without it the Character's name is shown, numbered when two Avatars share one.

### Undo, save, versioning
- **Undo:** the document is immutable in memory. Each committed gesture (pointer-up, dialog OK) pushes one snapshot. History is not persisted.
- **Saving:** explicit, plus an autosave to `episode.autosave.json`.
- **Versioning:** chained `migrate_N→N+1` functions run on load, and a `.bak` is written before the first upgraded save. A file with a newer `schemaVersion` opens read-only.

---

## 3. Engine changes

Tickets: [Can the engine step deterministically offline?](https://github.com/nur-zaman/puff-editor/issues/2) ([research](https://github.com/nur-zaman/puff-editor/blob/research/engine-determinism/docs/research/engine-determinism.md)), [Can several avatars and pose crossfades render in one frame?](https://github.com/nur-zaman/puff-editor/issues/3) ([research](https://github.com/nur-zaman/puff-editor/blob/research/multi-avatar-render/docs/research/multi-avatar-render.md)) and [How do Pose switches render?](https://github.com/nur-zaman/puff-editor/issues/9).

- **Fixed step:** with `manual: true` + `advance(1/30, 30)`, the engine advances 1/30 s per frame, and physics runs 8 substeps of 1/240 s. Preview, the worker and the render all use the same step size.
- **No `Math.random` and no wall clock.** All 12 `Math.random` sites in `motion.js` (blink, glance, breath period, idle and reaction picks, timers, voice vowel) are replaced by lookups into the **behavior plan** (§5).
  - Lip sync enters through the `lipOpen`/`lipForm` parameters (§4), not the random-vowel voice path.
  - The engine still needs `getState`/`setState` (§9) and a step that simulates without drawing.
- **Per Avatar, one Motion "brain"** drives all of its Poses: parameters, Expressions, lip sync, blink, Motions in progress and the plan lookups.
- **Per Pose, its own physics.** Every Pose that Avatar uses (its initial Pose plus every switch target) has its physics stepped every frame from frame 0, whether visible or not. Only visible Poses are deformed and drawn.
- **Per-frame loop:**
  ```
  brain.update(dt) → P;  for each used Pose: physics.step(P, dt);  for visible Poses: deform + draw
  ```
- **Renderer split:** replace the single `Renderer` with one shared WebGL2 context plus a drawable per Pose instance.
  - Remove the per-draw clear and resize, and separate `tick` from `draw`.
  - Add a compositor and readback module.
  - The per-instance Layout × alignment transform folds into `uScale`/`uOffset`.
- **New brain inputs:**
  - a per-motion "ignore face tracks" flag;
  - `speaking`/`voice` driven by the loudness pass;
  - a gaze/head bias for Listening reactions;
  - starting a Motion part-way, with `play.t = −at/30` for a negative `at`.
- **Exact seeking is impossible**, because springs, physics and plan state depend on the path taken. Renders simulate from frame 0, which costs about 3.6 s per Avatar for 30 minutes without drawing. Preview uses checkpoints (§9).
- **Determinism:** with these changes, runs are bit-identical on one machine. Pixels match on the same GPU and driver, but not across machines.
- **Memory:** about 8.5 MB of GPU memory per Pose and 8.3 MB per 1080p render target, all within the 4096 px texture limit.

---

## 4. Lip sync, Talking and Mute-mouth

Tickets: [Is Rhubarb Lip Sync good enough for our speech?](https://github.com/nur-zaman/puff-editor/issues/5) ([research](https://github.com/nur-zaman/puff-editor/blob/research/rhubarb-lipsync/docs/research/rhubarb-lipsync.md)), [Test lip sync on our real recordings](https://github.com/nur-zaman/puff-editor/issues/12), [How do Mute-mouth ranges and lip sync regeneration work?](https://github.com/nur-zaman/puff-editor/issues/17) and [How do automatic behaviors interact with timeline markers?](https://github.com/nur-zaman/puff-editor/issues/8).

### Generation (server, on import)
- **Command:** Rhubarb Lip Sync **1.14.0**, `rhubarb -r phonetic -f json --extendedShapes X --machineReadable`.
  - Bundle the 64-bit Windows build (`rhubarb.exe` + `res/sphinx`) with its `LICENSE.md` beside it.
  - Rhubarb splits long files and runs the pieces in parallel itself.
  - A 30-minute track takes about 20 s with default threads, so generation runs at import with a progress bar.
- **Storage:** the raw `mouthCues` JSON is the internal lip sync format, cached by audio sha256 plus the Rhubarb version.
  - There's **no Regenerate button and no recognizer choice**, because the same audio always gives the same cues. The only control is a tucked-away "clear lip-sync cache" action.
- **Fallback, unused in v1:** lipsync-2d (Apache-2.0) outputs the same JSON format.
- **Not yet tested on the owner's own voices**, because no recordings exist yet. Re-judge on the first real episode.

### Loudness pass and Talking
- **Measurement:** the server measures per-frame loudness of each Speaker track at 30 fps with ffmpeg, cached by audio sha256. This single pass feeds Talking, the lip sync gate, listening reactions and auto-leveling (§10).
- **When a frame is Talking:**
  - its level is above the track's noise floor plus `gate.floorOffsetDb`;
  - **and** its level is at least the loudest track's level in that frame minus `gate.bleedMarginDb`.
  - The noise floor is a low percentile of the track's level, or `speaker.noiseFloorDb` if set.
  - Talking starts after `gate.startFrames` frames and holds for `gate.holdFrames` frames.
  - Mute-mouth ranges don't affect Talking.
- **Settings UI:** the gate settings are per Episode. The bleed margin is shown up front, and the other three sit under an Advanced fold.
  - Dragging a setting live-updates the lip sync curve and the Talking bands.
  - The change is one undo step.
  - (Mic bleed made a silent listener's mouth move 72% of the time without the gate.)

### Per-frame mouth evaluation (client)
1. **Raw cue:** take the cue in effect at this frame.
2. **Gate:** force the cue to **X** on every frame where this Avatar isn't Talking. This is applied live in the client, not baked in on the server.
3. **Mute-mouth weight:** multiply the lip sync weight by the Mute-mouth weight. Inside a range the weight is 0, with a **3-frame** smoothstep fade at the edges.
   - Inside a range, the mouth follows only Expressions, Motions and idle face tracks.
4. **Closed-form blend:** turn the cue into `mouthOpen`, with about 40 ms opening and 70 ms closing. `mouthForm` switches at once, and A/X keep the previous form.
5. **Engine:** feed the result to the engine's `lipOpen`/`lipForm`.

The cue table is **fixed in code**, with no per-Character or per-Pose override; a bad-looking mouth gets fixed in the rig.

| Cue | Sprite / look | mouthOpen | mouthForm |
|---|---|---|---|
| A, X | closed | 0 | (held) |
| B | mouth_i | 0.30 | −0.85 |
| C | mouth_a_half (e) | 0.62 | −0.40 |
| D | mouth_a | 0.90 | 0 |
| E | mouth_o | 0.55 | +0.55 |
| F | mouth_o narrowed (u) | 0.40 | +0.90 |

### Edge cases
- **Replacing a Speaker track's audio** keeps the Mute-mouth ranges at their frames, and the cues and loudness are worked out again from the new file. If the duration changed, a warning says the ranges may be misplaced.

---

## 5. Automatic behaviors

Ticket: [How do automatic behaviors interact with timeline markers?](https://github.com/nur-zaman/puff-editor/issues/8).

- **Behavior plan:** each Avatar gets a precomputed plan of automatic events.
  - All randomness comes from `hash(avatar.seed, stream, window)` over fixed **10 s windows**, with streams for blink, glance, breath period, chin-tap, idle slots and listening-nod slots. The fbm wander is already a pure function of t.
  - Filtering **drops** events and never moves them, so an edit only affects its own neighbourhood.
  - The plan is evaluated at `frame + behaviorOffsetFrames`.
- **Idle motions** come only from the idle set (`IDLE_MOTIONS`: look around, side glance, sway, sigh, drowsy, stretch, peek, listen, tap, read script, fidget).
  - Candidate slots come every 5–10 s. Each slot's pick avoids the previous *candidate*, not the previous motion that played.
  - A slot is dropped when it falls within ±1 s of a manual Motion or a Pose switch, while the Avatar is Talking, when it would overlap a listening nod, or when `idleMotions` is off.
  - **While listening** only the attentive idle motions play: sway, peek (leaning in) and listen (the head bobbing along). A slot whose motion touches listening keeps its time and plays its *listening pick* instead: its own pick if that is attentive, otherwise a seeded attentive one that avoids the previous candidate's listening pick. Both pick sequences depend only on the seed. The inattentive ones (look around, side glance, drowsy, daydream, stretch, sigh, read script, fidget, tap) stay blocked while listening: they look away and would fight the listening gaze. Without this, real conversation left almost no span free of both talking and listening, and idle motions hardly ever played (#114: 0.38 per Avatar on a 76 s conversation and 0.13 on a 12 min one; afterwards about 1–2 a minute, at most about 3 a minute of listening).
  - Reaction Motions (nod, tilt, think, chuckle, shy, shake head, wink, greeting, surprise) appear only as manual markers.
- **Talking** drives the talker's talk-nod from the normalized level, as upstream's `talkNod` does. No idle motions play while an Avatar is Talking.
- **Listening:** an Avatar is listening while it isn't Talking and another Avatar is.
  - **When a turn starts** (someone starts Talking after ≥1.5 s in which no one was), the listener's gaze and head turn toward the **loudest talker's on-screen x** from the Layout, mirrored by flip.
  - The listener releases about 1 s after the talking stops.
  - **Nods** come from seeded slots every 8–15 s, once another Avatar's talk run is ≥3 s old. They use the nod's head tracks only, at reduced amplitude, and observe the same ±1 s exclusion around manual Motions and Pose switches. A nod is dropped if the listener Talks during it.
  - A **talk run** bridges pauses up to **20 frames (~0.67 s)**: natural pauses between phrases don't end it, and it ends after a longer pause. A nod may fall inside such a short pause. Without bridging, real conversation almost never had a 3 s run, so listeners hardly ever nodded (#107: on a real 76 s conversation, 0.13 nods per listener before and about 3–4 a minute of the other's talking after).
  - Off when `listeningReactions` is false.
- **Priority:**
  - A manual Motion always wins, and any overlapping auto one-shot is dropped, never queued or cut.
  - Among auto one-shots, listening nods come first: an idle motion that would overlap a nod is dropped, so idle motions never push nods off. Between idle motions, the earlier one keeps playing.
  - Inside an Expression range, auto motions play **without** face tracks (`FACE_TRACKS`). Manual Motions keep theirs.
  - Blink always applies on top.
- **Controls per Avatar:** Idle motions on/off, Listening reactions on/off, and a seed with a reroll button. Blink, breath and sway are always on, and there are no intensity sliders.

---

## 6. Poses and Pose switches

Ticket: [How do Pose switches render?](https://github.com/nur-zaman/puff-editor/issues/9).

- **Cut:** a cut is `transition: "cut"`, the same as `fadeFrames = 0`. The new Pose is drawn from frame `at`.
- **Crossfade:**
  - It runs over `[at, at + fade)`, where `fade = min(fadeFrames, nextSwitch.at − at)`.
  - The default `fadeFrames` is 15. The stored value is kept, and the UI shows the clamped part.
  - The blend weight is `smoothstep((f − at) / fade)`.
  - At most two Poses are ever blended.
- **Mixing:** both Poses render with the same transform into offscreen **premultiplied** textures, and the result is `mix(A, B, t)`. Per-layer alpha would let the avatar's own layers show through each other. The Alpha export blends the same way.
- **Transform:** each Pose is placed by Layout ∘ Pose alignment. Layout `x/y/scale/flip` places the alignment anchor, and flip mirrors around it.
- **Alignment UI:** the Character page has an "align poses" onion-skin view. It overlays the selected Pose on the initial Pose, with a draggable anchor and a scale field, rendered live.
- **Compatibility is lenient:** any Pose that loads is usable. The Library **warns** about differences that show across a switch, mainly missing mouth or eye sprites.
- **Broken references:**
  - A switch whose Pose is missing or fails to load is **skipped**: the Avatar holds its previous Pose and the marker shows as an error.
  - If the initial Pose is missing, the first Pose that loads is used.
  - A switch to the Pose already showing does nothing.
  - A **pre-render check** lists broken references. It warns but doesn't block.

---

## 7. Compositing and media

Tickets: [How do we decode video frame-exactly and feed frames to ffmpeg?](https://github.com/nur-zaman/puff-editor/issues/4) ([research](https://github.com/nur-zaman/puff-editor/blob/research/video-frames-ffmpeg/docs/research/video-frames-ffmpeg.md)) and [What is the render pipeline architecture?](https://github.com/nur-zaman/puff-editor/issues/10).

- **One WebGL2 compositor** is shared by preview and render. Everything is composited in WebGL, and ffmpeg only encodes.
- **Layer order (MP4):**
  1. Background
  2. Behind overlays, in lane order
  3. Avatars, in `avatars[]` order, with later Avatars on top
  4. Above overlays
  5. Cutaways
- **Alpha export:** Avatars only, on a transparent clear.
- **Video decode:** WebCodecs via **Mediabunny** (`VideoSampleSink`/`CanvasSink`), using the same code in preview and render.
  - The frame shown at t is the last one with a timestamp ≤ t.
  - A looping clip reads source time `sourceIn + (t − start) mod D`, computed in µs.
  - ffmpeg on the server only makes import-time proxies, for codecs the browser can't decode.
- **Readback:**
  - A final shader pass flips the image, because readback is bottom-up.
  - For the Alpha export, the same pass writes **straight (un-premultiplied) alpha**.
  - Async `readPixels` goes into double-buffered PBOs, guarded with `fenceSync`.

---

## 8. Timeline editor

Tickets: [What should the timeline feel like?](https://github.com/nur-zaman/puff-editor/issues/11) ([prototype, variant C](https://github.com/nur-zaman/puff-editor/blob/prototype/timeline-feel/prototype/timeline/index.html)) and [Build the timeline UI ourselves or use a library?](https://github.com/nur-zaman/puff-editor/issues/6) ([research](https://github.com/nur-zaman/puff-editor/blob/research/timeline-ui/docs/research/timeline-ui.md)).

### Implementation
- **Built in-house** in React 19, counting in frames. No timeline library is used; dnd-timeline (MIT) is optional for drag and resize.
- **Editable lanes** are windowed React DOM.
- **Dense read-only lanes** (lip sync and waveforms) are canvas.
- **Waveform peaks** come from the server via ffmpeg and are cached (§2). Avoid LGPL and GPL waveform tools (peaks.js, waveform-data, audiowaveform).

### Layout (variant C)
- **Screen areas:**
  - the palette on the left;
  - the preview at top centre, with the transport under it;
  - an **overview strip** for the whole Episode, showing Talking bands per Avatar, item ticks, the playhead and a draggable viewport;
  - the zoomed timeline below that;
  - the inspector fixed on the right.
- **Lanes are grouped by item kind**, with one sub-row per Avatar: Voice, Lip sync, Motions, Expressions, Pose, Mute-mouth. Overlays and Background follow at Episode level.
- **Collapsing:** each group collapses to one summary row.
- **Lip sync lane:** a canvas curve of mouth openness per Avatar, with Mute-mouth ranges darkened over it.
- **Pose lane:** tints each held Pose, draws crossfades as gradients and marks switches with "→ Pose, cut" or "⤳ N f".
- **Expression ranges** show their fades.
- **Automatic Motions** (idle one-shots and listening nods from the behavior plan, §5) show on each Avatar's Motions lane as faint dashed spans, read-only: they aren't items, can't be selected and aren't listed anywhere else (#66). They move when the seed, Idle motions, Listening reactions, Talking or a nearby manual Motion or Pose switch changes. The Inspector notes when each kind plays.
- **Overlay boxes** are moved and resized by dragging in the preview. A box drawn behind the Avatars is grabbed only where no Avatar covers it, unless its clip is selected: the selected Overlay's box and handle take the pointer before any Avatar (#106).

### Interactions
- **Adding items:**
  - Drag from the palette onto the matching lane. A drop on the wrong lane is refused with a hint.
  - Double-click a lane.
  - Use a keyboard shortcut.
  - Right-click a lane for an add menu at the cursor: Paste here, Motion, Expression range, Pose switch to the next Pose, Mute-mouth range, Overlay or Background.
- **Right-click on an item:** Copy, Cut, Duplicate, Delete, or Split at playhead.
- **Copy, cut, paste and duplicate (#69):** the clipboard holds one item, inside the editor. Ctrl+V pastes it at the playhead: a per-Avatar item on the target Avatar's lane, an Overlay on its own Overlay lane, a Background clip on the Background. **Paste here** pastes at the clicked frame, on that row's Avatar or Overlay lane. Ctrl+D duplicates the selected item right after itself on the same lane: a range at its end, a marker 1 s later. The copy keeps every field (fades, intensity, transition, box, source in-point) and gets a fresh id; it is placed by the add rules: an Expression can't start inside another and is clamped to the next, Mute-mouth merges with what it touches, two Pose switches never share a frame (and a Pose switch pastes only onto an Avatar of the same Character), and clips may overlap. Each paste, cut or duplicate is one undo step and selects the new item. The keys never act in a text box or an open menu, and with nothing selected (or nothing copied, for Ctrl+V) they stay the browser's.
- **Importing Media (ADR 0008):** **Import…** in the palette, or files dropped on the palette, copy the files into the Episode, one undo step each. An image or video dropped on a Background or Overlay lane is imported and placed there as one step. A recording is refused on a lane, with a pointer to Add Avatar. An unused file can be removed from the palette; the file stays in `media/`.
- **Adding an Avatar (ADR 0008):** **Add Avatar…** opens a dialog: Character, initial Pose (built ones only), Speaker track (required: an unused recording, or import one) and Name. OK is one undo step. The new Avatar takes the scale of the largest existing Avatar and goes in the widest free gap of the frame, the others not moving; if it doesn't fit there, everyone is re-spaced Side by side in the same step (#104). Its gain is auto-levelled when its loudness arrives (folded into the add's undo step while that is the latest).
- **Removing an Avatar:** from the Inspector or a right-click on its lanes, one undo step, no confirmation. Its media stays imported.
- **Replace recording…** (Inspector): another recording for the Speaker track, one undo step. Markers and Mute-mouth ranges stay at their frames; a hint warns when the length differs.
- **Editing:** drag to move, and drag edges to resize. Each gesture is one undo step on pointer-up.
- **Snapping:** items snap to frames, the playhead, in/out marks and item edges. Hold Alt to bypass.
- **Merging:** Mute-mouth ranges that overlap or touch merge on commit (§4).
- **Shortcuts:**

| Key | Action |
|---|---|
| Space | play / pause |
| J / K / L | shuttle (repeat L for 2×/4×/8×; see §9) |
| ← / → | 1 frame (Shift: 1 s) |
| ↑ / ↓ | previous / next edit point |
| Home / End | start / end |
| I / O | mark in / out (Esc clears) |
| Ctrl+L | loop toggle (call `preventDefault`; pick another key if Chrome won't allow it) |
| [ / ] | previous / next target Avatar for new items (Tab and Shift+Tab move the focus, as usual) |
| M | add Motion at playhead |
| 1–9 | Motion kind (retypes a selected Motion, unless the playhead moved since it was selected) |
| E | Expression range (I→O, else 2 s) |
| U | Mute-mouth range (I→O, else 2 s) |
| P | Pose switch to the next Pose |
| S | split selected range at playhead |
| Delete | delete |
| Ctrl+C / Ctrl+X | copy / cut the selected item |
| Ctrl+V | paste at playhead (target Avatar's lane for per-Avatar items, else the item's own lane) |
| Ctrl+D | duplicate the selected item right after itself |
| Ctrl+Z / Ctrl+Shift+Z | undo / redo |
| = / − | zoom around playhead (Ctrl+wheel: around cursor) |
| \ | fit Episode |
| wheel | scroll sideways |

---

## 9. Preview playback

Ticket: [How does preview playback work?](https://github.com/nur-zaman/puff-editor/issues/14).

### Quality and clock
- **Quality:** the preview uses the render's compositor at the preview panel's pixel size (DPR-aware). It is always full quality, and a slow frame is dropped rather than simplified. There's no draft mode.
- **Master clock:** the **AudioContext**.
  - Mediabunny's `AudioBufferSink` decodes each Speaker track in chunks just ahead of the playhead. Nothing is decoded whole, since 30 minutes of float audio is about 690 MB per track.
  - Each chunk is scheduled as an `AudioBufferSourceNode` into that track's `GainNode` (`volumeDb`), then through a master **peak limiter**. There's no −14 LUFS gain in preview (§10).
  - The playhead frame is `startFrame + floor((ctx.currentTime − ctxStart) × 30)`.
- **When drawing falls behind, audio wins.** The rAF loop steps the engine through every tick up to the clock's frame and draws only the latest. Motion stays exact, frames are dropped, and a "dropping frames" indicator appears.
- **Video clips:**
  - A decoder for each clip starts about 2 s before the clip enters, into a small ring of decoded frames.
  - During playback, a frame that isn't ready yet is replaced by the latest one available.
  - When paused or scrubbing, the preview always waits for the exact frame.

### Transport
- **Scrubbing and arrow steps** show the exact frame: restore the checkpoint, then step forward. Each new frame plays a ~33 ms grain of the mix.
- **L (forward):** 1× is normal play. 2× plays audio at `playbackRate = 2` (pitch may rise) and steps the engine 2 ticks per frame. 4× and 8× are silent.
- **J (reverse):** silent at any speed. Each tick seeks to the exact frame.
- **Loop (Ctrl+L):** off by default. When on, playback that starts inside `[in, out)` wraps from out back to in.

### State checkpoints
- **Contents:** one checkpoint per Avatar, every **60 frames**, kept in memory: the brain, the physics of every Pose in use, sprite state and plan state, via `getState`/`setState`.
- **Filling:** a **Web Worker** runs the same engine code, simulate-only. It fills checkpoints eagerly from the first invalid one.
  - A seek is then a restore plus at most 59 steps (under 5 ms).
  - A seek past the fill front waits for the worker, with a "Simulating…" hint.
  - The main thread and the worker must use identical engine code and dt.
- **Invalidation:** diff the old and new Episode **per Avatar**. Round the earliest changed input frame down to its 10 s plan window, and drop that Avatar's checkpoints from there on.
  - A Motion with a negative `at` counts from frame 0.
  - **From frame 0 for that Avatar:** a change to its seed, behaviour toggles, initial Pose or Speaker media.
  - **From frame 0 for every Avatar using the Pose:** a Pose hot-reload.
  - **From frame 0 for every Avatar:** a change to the gate settings or the Layout (Listening glances depend on positions).
  - **Nothing dropped:** Background, Overlay and volume edits.
  - Undo and redo use the same diff.
- **Editing behind the playhead during playback** doesn't interrupt it. The next checkpoint boundary the playhead crosses after the refill restores the new state.

---

## 10. Audio mix

Ticket: [How is the episode audio mixed?](https://github.com/nur-zaman/puff-editor/issues/16).

- **One gain per Speaker track** (`speaker.volumeDb`), with no automation.
- **Auto-level on import:**
  - It measures loudness over the track's **Talking frames only** and sets the gain that brings the track to **−20 LUFS**.
  - It re-runs only when the media is replaced or the user clicks **Re-level**, and it never overwrites a gain set by hand.
- **Mix format:** 48 kHz stereo. Inputs are resampled, and mono is upmixed and centred, with no panning by Layout.
- **Mix chain:** `volume=<volumeDb>dB` per input → `amix=normalize=0`, trimmed to the job's range.
- **MP4 master:** **−14 LUFS integrated, −1 dBTP**, in two passes over the exact audio being written. A full Episode, a Range render and a Short each land at −14 on their own.
  1. **Measure:** mix → `ebur128` (or `loudnorm` with `print_format=json`) to get the integrated loudness `I`.
  2. **Apply:** mix → `volume=(−14 − I)dB` → a true-peak limiter at −1 dBTP. The gain is static; the limiter only catches peaks.
  3. **Encode:** AAC 192k.
- **Alpha export:** track gains and mix only, with no master gain and no limiter, written as `pcm_s24le`. If the mix peaks above 0 dBFS, the render shows a warning.
- **Preview:** the same gains, plus a peak limiter, without the master gain (§9).

---

## 11. Render pipeline

Tickets: [What is the render pipeline architecture?](https://github.com/nur-zaman/puff-editor/issues/10) and [How do we decode video frame-exactly and feed frames to ffmpeg?](https://github.com/nur-zaman/puff-editor/issues/4).

### Queue and jobs
- **The `/render` page** runs in its own tab and draws every frame.
  - The server keeps a **render queue** for the whole Workspace and runs **one job at a time**. The page works through the queue and must stay open.
  - The editor shows each job's status.
  - The loop never depends on rAF or timers. It waits only on decode, readback and POST promises.
- **Render job:** stored at `episodes/<id>/exports/.jobs/<jobId>/job.json`. It holds:
  - an **Episode snapshot**;
  - the kind, `mp4` or `alpha`;
  - the range, either the whole Episode or `[in, out)` for a **Range render**;
  - sha256 hashes of the Library Pose files it uses.
- **Resuming** always uses the snapshot. If a used Pose's hash has changed, the render page warns and offers a restart.

### Phases
1. **Prepare:** builds any missing lip sync, loudness, video proxies and peaks through the normal cache, with progress. Clicking Render never fails because a cache isn't ready.
2. **Audio:** one ffmpeg chain per job, as described in §10.
3. **Video:** rendered in **10-second segments** of 300 frames, each with its own ffmpeg process. A render that stops (a closed or hung tab, a server restart) resumes from the last finished segment, so it loses at most 10 s of work.
   - First, the page simulates without drawing from frame 0 to the range's in-point or the resume point.
   - It then composites each frame (§7) and reads it back through PBOs.
   - Frames are sent in batched POSTs of about 4 frames to a Vite middleware, which writes them to ffmpeg stdin with drain backpressure. Nothing is buffered in full; 30 minutes of raw frames is about 450 GB.
   - The upload worker reads every response body, also on success. An unread `Response` keeps its request and its 33 MB body alive until a garbage collection, and the worker's tiny heap never triggers one: the tab grew by about 16 MB a frame and hung after about 970 frames (#75).
   - **Stalls:** a segment that receives no frames for 2 minutes fails its job with a message (the tab hung, crashed or was closed). A lost WebGL context fails the job too. Both keep the finished segments for Resume.
4. **Finalize:** the concat demuxer joins the segments with `-c copy`, and the audio is muxed in (with `+faststart` for the MP4).
   - The output is `exports/<episode>-<yyyy-mm-dd-hhmm>.mp4` or `…-alpha.mov`. A new render never overwrites an old one.
   - The job folder is deleted when this succeeds.

### Encoders
These commands were verified locally in the video/ffmpeg research. The research ran them as a single command with audio, but here each video segment is encoded **without audio**; the audio comes from the Audio phase and is muxed in at Finalize. `W×H` is the Episode's `width`×`height`.

```
# MP4 segment
ffmpeg -hide_banner -y -f rawvideo -pix_fmt rgba -s WxH -framerate 30 -i pipe:0
  -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709"
  -c:v libx264 -preset medium -crf 18 -profile:v high -an seg_NNN.mp4

# Alpha export segment
ffmpeg -hide_banner -y -f rawvideo -pix_fmt rgba -s WxH -framerate 30 -i pipe:0
  -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -alpha_bits 16 -vendor apl0
  -colorspace bt709 -color_primaries bt709 -color_trc bt709 -an seg_NNN.mov
```

- **GPU H.264 encoder (#80):** at startup the server encodes five 1080p test frames with `h264_nvenc`, then `h264_qsv`, then `h264_amf`, and uses the first one that works. Otherwise it falls back to `libx264` as above. Listing encoders isn't enough, because ffmpeg builds list nvenc on machines without an NVIDIA GPU. The GPU encoders get NV12 input (still 4:2:0) and quality settings close to CRF 18: nvenc `-preset p5 -tune hq -rc vbr -cq 19 -b:v 0`, qsv `-preset medium -global_quality 20`, amf `-quality quality -rc cqp -qp_i 18 -qp_p 20 -qp_b 20`. They also get the BT.709 tags as output options. `PUFF_VIDEO_ENCODER` (`nvenc`, `qsv`, `amf`, `x264`/`cpu` or an ffmpeg name) skips the probe. A job records its encoder at its first segment and keeps it on Resume, so its segments always join with `-c copy`. The Alpha export stays ProRes 4444 on the CPU, because no GPU ProRes 4444 encoder is available. `/render` shows the encoder in use.
- **Which GPU draws:** the WebGL compositor asks for `powerPreference: 'high-performance'`. On a dual-GPU Windows machine, Chrome may still draw on the integrated GPU. Windows' per-app graphics setting (Settings → System → Display → Graphics → the browser → High performance) decides. `/render` shows the GPU that draws (its WebGL renderer string) next to the encoder.
- `setparams` is required. Without it, the stream tags are not BT.709.
- Each x264 segment starts on an IDR frame. ProRes is intra-only, so its segments need nothing special.
- At Finalize, the MP4 gets AAC 192k at 48 kHz stereo with `-movflags +faststart`, and the `.mov` gets `pcm_s24le`.
- **Import proxy** for video the browser can't decode: `ffmpeg -i in.mov -c:v libx264 -preset fast -crf 16 -pix_fmt yuv420p -g 30 -an proxy.mp4`. The `-g 30` gives a key frame every second, so seeks are short.

### Progress, cancel, disk
- **Progress:** the page shows frame/total, fps and ETA.
- **Cancel** stops the current segment, deletes that partial segment and keeps the job resumable. **Discard** deletes the job.
- **Disk check:** before starting, the job estimates its output size and warns if free disk space is short. ProRes can reach tens of GB.
- **Expected throughput:** ffmpeg plus transport ran at about 70 fps (x264) and about 45 fps (ProRes) on the owner's PC.
- **Measured end to end (§13.2):** the whole /render loop on AMD Radeon integrated graphics (ANGLE D3D11) at 1920×1080 with two Avatars, a Background and an Overlay ran at about **40 fps for MP4** (25 ms/frame) and **20 fps for Alpha** (49 ms/frame; ProRes 4444 encoding alone takes about 20 ms/frame here). The browser's own share is about 15–22 ms/frame: rig 0.3–2, video and stills 0.3–5, draw 11–14 and readback wait 3. Two things made this possible. The page uploads frames from a worker, because a fetch with a 33 MB body cost the main thread ~95 ms/frame. The server writes each batch to ffmpeg in one write, because writing small socket chunks and waiting for drain cost ~120 ms/frame on Windows. Under Playwright, every request body is also copied over the automation connection, so automated runs are 5–10× slower than a normal tab.

---

## 12. Make short from range

Tickets: [How does Make short from range cut the timeline?](https://github.com/nur-zaman/puff-editor/issues/13), [What is the Episode project file schema?](https://github.com/nur-zaman/puff-editor/issues/7), [How do automatic behaviors interact with timeline markers?](https://github.com/nur-zaman/puff-editor/issues/8) and [How do Mute-mouth ranges and lip sync regeneration work?](https://github.com/nur-zaman/puff-editor/issues/17).

From `[in, out)`, the Short gets a **new Episode folder** at 1080×1920, with every time value shifted by `−in`.

### Storage
- **Audio:** ffmpeg trims each Speaker track to `[in, out)` as a new WAV.
- **Lip sync:** the parent's raw cues are sliced and shifted, then cached under the new WAV's hash, so Rhubarb doesn't re-run.
- **Media:** Background and Overlay files used in the range are copied whole.
- **Fields carried over:**
  - `derivedFrom` records where the Short came from;
  - `volumeDb` is copied unchanged;
  - `speaker.noiseFloorDb` is set to the parent's computed noise floor, so the gate matches frame for frame;
  - `gate` is copied.
- **Every Avatar is kept**, even one whose track is silent in the range.

### Cutting
- **Ranges and clips:** Expression ranges, Mute-mouth ranges and clips that cross `in` or `out` are clipped. Anything wholly outside is dropped.
  - A clip cut at `in` advances `sourceIn` by `(in − start)`, modulo the media length if it loops.
  - A clipped Expression gets fade 0 on the cut edge, so the Short opens at full intensity.
- **Motions:**
  - A marker that started before `in` and is still playing there is kept with a **negative `at`**. It starts part-way and is drawn clipped at frame 0.
  - Finished markers and markers at or after `out` are dropped.
  - A Motion running past `out` is cut off at render.
- **Poses:** `initialPoseId` is the Pose in effect at `in`. If `in` falls inside a crossfade, the Short takes the target Pose and drops the partial crossfade. Switches inside `(in, out)` are kept.

### Behavior, Layout and overlays
- **Behavior:**
  - Each Avatar's **seed is copied**, and `behaviorOffsetFrames = in`, so blinks and idle motions land where they did in the source.
  - Springs and physics start at rest, and that small divergence is accepted.
  - Listening directions are recomputed from the Short's own Layout.
- **Default Layout:** stacked, chosen in the Make short form (#78). The frame's height splits into one row per Avatar, top to bottom in their left-to-right order. Each Avatar is centred, stands on its row's bottom edge and is scaled to fill the row's height or 90% of the width, whichever is smaller, never past the art's own pixels, each keeping its flip. One Avatar fills the frame.
  - The form also offers **side by side**: Avatars spaced evenly across the width, bottom-aligned, at one shared scale: the largest parent scale, or less so that every Avatar fits its slot (#104). In 9:16 this leaves them small.
  - The Layout is stored rounded (whole pixels, scale to 3 decimals). The owner then adjusts it or applies a Layout preset.
- **Boxed overlays** keep their aspect ratio, are scaled to fit the 9:16 width with margins, and are centred horizontally at the same relative height. Cutaways need no box.

---

## 13. Build-time acceptance checks

These are not open decisions. They're measurements to take while building.

1. Import an Alpha export test file into DaVinci Resolve with Alpha Mode set to **Straight**, and confirm the transparency.
2. Measure the browser's per-frame render cost (rig, draw, video decode and an 8 MB readback). It decides real render time.
3. Check from a screenshot that the offscreen targets don't need MSAA.
4. Re-judge lip sync, and tune the gate defaults, on the owner's own two-mic recordings once they exist.
5. Confirm that Ctrl+L can be captured in Chrome; otherwise pick another loop key.

---

## 14. Out of scope

- Mixed single-file audio with automatic speaker separation, which the owner deferred.
- Hand-editing mouth keys, Avatar transform keyframes, overlay clip audio and 4K output.
- Tracking upstream mesh-avatar-studio ([ADR 0001](adr/0001-one-time-copy-of-mesh-avatar-studio.md)).
- Rigging the friend's avatar (Nurani), which is content work rather than editor work.

## 15. Licences to credit

- **mesh-avatar-studio:** MIT.
- **Rhubarb Lip Sync:** MIT. Keep its `LICENSE.md` beside the binary.
- **Mediabunny:** MPL-2.0, used as an unmodified dependency.
