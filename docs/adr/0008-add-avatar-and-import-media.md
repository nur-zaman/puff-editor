---
status: proposed
---

# Adding Avatars and importing Media in the Episode editor

Draft for #60. The options marked **(recommended)** are proposals; the owner picks before the build starts.

Today an Avatar or a Background/Overlay file reaches an Episode only by hand-editing `episode.json`. The decision: Media is imported into the Episode with the existing `POST /api/episodes/<id>/media` route, and the import is recorded in the media table as soon as it lands. An Avatar is added through one dialog that picks a Character, its initial Pose and its Speaker track. Every change to the document stays one undo step. The server keeps no extra state. Files copied into `media/` are never deleted by an edit, so undo can always bring back what an earlier step pointed at.

## Media import

- **Ways in:** an **Import…** button at the top of the palette (a file picker, several files at once), and dropping files from the desktop onto the palette. Dropping a file on a Background or Overlay lane imports it and places a clip where it lands. A drop on the Voice lane is refused with a hint that points to **Add Avatar**. Audio dropped on the palette is imported and appears under the Add Avatar dialog's "Speaker track" choices. It is not placed anywhere.
- **Transport:** one request per file to the existing `POST /api/episodes/<id>/media?name=<file>` with the tab's `X-Lock-Token`. Upload progress comes from `XMLHttpRequest.upload.onprogress`, because `fetch` reports no upload progress. Cache progress after the upload comes from the existing `media-progress` events. The server already copies the file into `media/`, hashes it on the way, reuses a file whose content is already there, probes it and starts the caches. No new server route is needed for importing.
- **Record in the document:** on a 201 the editor commits the returned entry under a new media key, as one undo step ("Import <file>"). Undoing it removes the key, but the copied file stays in `media/`. Importing the same file again reuses that file (the server matches it by hash), so nothing is copied twice.
- **Accepted kinds** are whatever ffprobe recognises as audio, video or image. A 422 from the server shows its message as a hint, and the document doesn't change.
- **Read-only tab:** Import and Add Avatar are disabled with the read-only banner's reason. The server would answer 423 anyway.

## Ids

- Every id in `episode.json` is unique across media keys, Avatars, markers, ranges and clips (`episodeIds`, enforced by `validateEpisode`; #73 makes the message name the clash).
- **Option A (recommended): the editor makes every id, and the user never types one.** Avatar ids and media keys come from `newId(episodeIds(doc))`, short random strings as spec §2 says. The #73 clash can't happen from the UI. A hand-edited file is still checked by the validator.
- **Option B: readable slugs.** The Avatar id is a slug of its name (`host`, `guest`) and the media key is a slug of the file stem (`nur-wav`), each made unique with `-2`, `-3`… against `episodeIds`. Easier to read in `episode.json`, but it departs from spec §2, and a name like `host` easily collides with a media key named after `host.wav`, which is the #73 case.
- **Option C: the user types the Avatar id** in the dialog, checked live against `episodeIds`. Rejected for the recommendation: an id is not something the user should need to understand.

## Avatar name

- **Option A (recommended): an optional `name` on the Avatar**, as a build-time addition to schemaVersion 1 in the style of ADR 0003 (no migration; absent means "use the Character's name"). The dialog fills it with the Character's name, and the Inspector edits it (one undo step). `avatarNames` prefers it, numbering only when two names are the same. It doesn't affect the simulation, so changing it drops no checkpoints.
- **Option B: no stored name.** Keep today's rule: the Character's name, numbered when two Avatars share one. Nothing to save, but two different people played by one Character (a generic guest) can only be told apart as "Guest 1" and "Guest 2".

## Adding an Avatar

The **Add Avatar** dialog (`role="dialog"`, so the editor shortcuts leave its keys alone, see #85) asks for:

1. **Character:** from `GET /api/library`. Characters with no built Pose are listed but disabled, with "Build a Pose in the Library first" and a link to the Character page.
2. **Initial Pose:** the built Poses of that Character, with the first built one preselected. The thumbnail is the Pose's `source.png`.
3. **Speaker track:**
   - **Option A (recommended): required.** Choose an imported audio file that no other Avatar uses, or **Import…**/drop one in the dialog. OK is disabled until there is one. This matches the glossary ("driven by one Speaker track") and the validator, which requires `speaker.media`.
   - **Option B: optional.** A silent Avatar (a mascot with no voice) gets no Speaker track. This needs a schema change (`speaker` optional), and every reader of `speaker` (Talking, mix, render, Short) must handle its absence. Better left for a later issue if it's wanted.
   - Sharing one recording between two Avatars is refused: each Avatar has its own Speaker track.
4. **Name:** prefilled from the Character (if the name option above is accepted).

OK commits the Avatar as **one undo step**: the new `avatars[]` entry, appended last (drawn on top), plus the media entry if it was imported inside the dialog. Defaults: a random `seed`, `idleMotions` and `listeningReactions` on, `volumeDb: 0`, no markers. The new Avatar becomes the target Avatar for new items.

### Placement

- **Option A (recommended): place only the new Avatar.** Its anchor goes in the middle of the widest free horizontal gap between the existing Avatars' anchors and the frame edges, on the bottom edge. It is scaled to fit 90% of the frame height and is never enlarged past scale 1, and `flip` is false. Existing Avatars don't move. To re-space everyone, the user applies the built-in **Side by side** preset from #94 (another undo step). The art size comes from the Pose's `rig.json` image size and its Library alignment, the same `ArtInfo` that Make short uses.
- **Option B: re-space every Avatar** with `sideBySide` on each add. It matches the issue's "placed side by side with the others" exactly, but it overwrites Layout the user may already have arranged by hand.

### Auto-level

Spec §10 sets the gain "on import", but the loudness cache isn't ready when the Avatar is committed: about 1 s for 76 s of audio, about 6 s for 12 minutes. Auto-level only runs from the Inspector's Re-level button today.

- **Option A (recommended): level when the loudness arrives.** The editor remembers the Avatars waiting for a level, for this session only. When their loudness cache loads, it computes `autoLevelGain` over their Talking frames and applies `applyAutoLevel`, which leaves a gain set by hand alone. If the add is still the latest undo step, the gain is folded into it (a new `EpisodeHistory.amend`). Otherwise it is its own "Auto-level" step. One Ctrl+Z then removes the Avatar and its level together. If the tab closes first, nothing is lost: the Avatar keeps 0 dB, and Re-level fixes it.
- **Option B: wait in the dialog.** OK waits for the loudness and commits the Avatar with its gain already set. One clean undo step, but the dialog blocks for several seconds on a long track.
- **Option C: always a separate undo step.** Simplest, but the first Ctrl+Z after adding an Avatar only resets its volume, which feels like the undo didn't work.
- Existing Avatars are not re-levelled when another one is added, even though the new track changes their Talking frames (the bleed margin is relative to the loudest track). Spec §10 says auto-level re-runs only on import or Re-level.

## Caches

- Caches stay keyed by the media's sha256 (spec §2) and are never part of undo. Import already starts loudness, peaks, lip sync (when Rhubarb is available) and video proxies in the background.
- The editor keeps its loaded Characters and caches in step with the **current document**, not with the document it opened. After any commit, undo, redo or autosave restore, a Character or Speaker sha256 that isn't loaded yet is fetched, and the cache poll and the `media-progress` listener include it. Today both cover only the Avatars present at page load, so a new Avatar would never get its waveform or lip sync.
- Removing an Avatar, or undoing its add, leaves its cache files alone. A later redo or a re-import finds them still valid.
- Checkpoints already handle this: `invalidation` drops every Avatar's checkpoints from frame 0 when the set or order of Avatars changes, or when any Speaker's media changes.

## Removing an Avatar or replacing its recording

- **Remove Avatar** (in the Inspector, and in the right-click menu of that Avatar's lanes) deletes the Avatar with all its markers and ranges, as one undo step and without a confirmation, because Ctrl+Z restores everything. A hint says "Removed <name>. Ctrl+Z to undo." Its media entry stays in the table, so it can be chosen again.
- **Replace recording…** (Inspector) imports or picks another audio file and points `speaker.media` at it, as one undo step. Spec §4: Mute-mouth ranges and every marker stay at their frames, and the cues and loudness come from the new file. If the length changed, a hint warns that the ranges may be misplaced. The gain is levelled again as on add, unless it was set by hand (spec §10, ADR 0003).
- **Removing imported media:** an Overlay or Background file that no clip uses can be removed from the palette (one undo step). The file stays in `media/` (see below). Removing media that a clip or Avatar uses is refused, with a hint naming the user.

## Files on disk

- **Option A (recommended): never delete in v1.** A file in `media/` that no saved or autosaved document refers to stays until the Episode is deleted. This is safe with undo, autosave restore and Shorts (which copy their own media). The cost is disk space for imports that were abandoned.
- **Option B: a "Remove unused files" action** on the home page or the Episode, which moves files that neither `episode.json` nor `episode.autosave.json` uses to `.trash/`. It could come later without changing this design.

## Minimum UI

- Palette: **Import…** and a drop zone at the top. Media is grouped as Audio (with which Avatar uses it, or "unused"), Images and Video. Each entry shows upload and cache progress while it is being prepared.
- Header or palette: an **Add Avatar** button. The empty state of a new Episode, with no Avatars, shows it in the middle of the timeline: "Add an Avatar to start: a Character, a Pose and its recording."
- The Add Avatar dialog as described above.
- Inspector, in the Avatar section: Name (if accepted), **Replace recording…** and **Remove Avatar**.
- Timeline: the new Avatar's Voice and Lip sync lanes show "Preparing… N%" until their caches arrive. The Episode length updates when the first Speaker track is added.
