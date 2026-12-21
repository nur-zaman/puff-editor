---
status: accepted
---

# Adding Avatars and importing Media in the Episode editor

Built for #60. Before this, an Avatar or a Background/Overlay file reached an Episode only by hand-editing `episode.json`.

The decision: Media is imported into the Episode with the existing `POST /api/episodes/<id>/media` route, and the import is recorded in the media table as soon as it lands. An Avatar is added through one dialog that picks a Character, its initial Pose and its Speaker track. Every change to the document stays one undo step. The server keeps no extra state. Files copied into `media/` are never deleted by an edit, so undo can always bring back what an earlier step pointed at.

## Media import

- **Ways in:** an **Import…** button at the top of the palette (a file picker, several files at once), and dropping files from the desktop onto the palette. Dropping an image or video on a Background or Overlay lane imports it and places a clip where it lands, as one undo step. A recording dropped on a lane is refused with a hint that points to **Add Avatar**. Audio imported from the palette is listed as "unused" and offered as a Speaker track in the Add Avatar dialog. It is not placed anywhere.
- **Transport:** one request per file to `POST /api/episodes/<id>/media?name=<file>` with the tab's `X-Lock-Token`. Upload progress comes from `XMLHttpRequest.upload.onprogress`, because `fetch` reports no upload progress. The server copies the file into `media/`, hashes it on the way, reuses a file whose content is already there, probes it and starts the caches. An empty body gets 400 and a declared length over 4 GB gets 413, before anything is copied.
- **Record in the document:** on a 201 the editor commits the returned entry under a new media key, as one undo step. Undoing it removes the key, but the copied file stays in `media/`. Importing the same file again reuses that file and its key, so nothing is copied or listed twice.
- **Accepted kinds** are whatever ffprobe recognises as audio, video or image. A 422 from the server shows its message as a hint, and the document doesn't change.
- **Read-only tab:** Import and Add Avatar are disabled. The server would answer 423 anyway.

## Ids

The editor makes every id, and the user never types one. Avatar ids and media keys come from `newId(episodeIds(doc))`, short random strings as spec §2 says, so the clash of #73 can't happen from the UI. A hand-edited file is still checked by the validator.

## Avatar name

An Avatar has an optional `name`, a build-time addition to schemaVersion 1 in the style of ADR 0003 (no migration; absent means "use the Character's name"). The dialog fills it with the Character's name and stores it only when it differs; the Inspector edits it (one undo step). `avatarNames` prefers it, numbering only when two names are the same. It doesn't affect the simulation, so changing it drops no checkpoints.

## Adding an Avatar

The **Add Avatar** dialog (`role="dialog"`, so the editor shortcuts leave its keys alone, see #85) asks for:

1. **Character:** from `GET /api/library`. Characters with no built Pose are listed but disabled, with "Build a Pose in the Library first" and a link to the Character page.
2. **Initial Pose:** the built Poses of that Character, with the first built one preselected. The thumbnail is the Pose's `source.png`.
3. **Speaker track (required):** an imported recording that no other Avatar uses, or **Import recording…**/a drop in the dialog. OK is disabled until there is one. Sharing one recording between two Avatars is refused: each Avatar has its own Speaker track.
4. **Name:** prefilled from the Character.

OK commits the Avatar as **one undo step**: the new `avatars[]` entry, appended last (drawn on top), plus the media entry if it was imported inside the dialog. Defaults: a random `seed`, `idleMotions` and `listeningReactions` on, `volumeDb: 0`, no markers. The new Avatar becomes the target Avatar for new items.

### Placement

*Updated by #104.*

The new Avatar is placed by `placeNewAvatar`; `flip` is false. The art size comes from the Pose's `rig.json` image size and its Library alignment, the same `ArtInfo` that Make short uses.

- **The first Avatar** stands in the middle of the frame on the bottom edge, scaled to fit 90% of the frame height and 95% of the width, never enlarged past scale 1.
- **Later Avatars match the scale of the largest existing Avatar** (at most 90% of the frame height), so two Avatars of the same Character come in the same size (#104). Scale is relative to the Library alignment, so different Characters come in at their aligned sizes.
- If the art fits, at that scale, in 95% of the widest free horizontal gap between the existing Avatars' drawn art and the frame edges, it goes in the middle of that gap, standing on the bottom edge. Existing Avatars don't move.
- Otherwise every Avatar is re-spaced as the built-in **Side by side** Layout preset (#94) would place them, the new one in the gap's order, in the same undo step as the add.

*Changed by #104:* before, the new Avatar was shrunk to fit the gap and nobody moved, so a second Avatar of the same Character came in visibly smaller.

### Auto-level

Spec §10 sets the gain "on import", but the loudness cache isn't ready when the Avatar is committed: about 1 s for 76 s of audio, about 6 s for 12 minutes. So the editor remembers the Avatars waiting for a level, for this session only. When their loudness cache loads, it computes `autoLevelGain` over their Talking frames and applies `applyAutoLevel`, which leaves a gain set by hand alone. If the add is still the latest undo step, the gain is folded into it (`EpisodeHistory.amend`); otherwise it is its own step. One Ctrl+Z then removes the Avatar and its level together. If the tab closes first, nothing is lost: the Avatar keeps 0 dB, and Re-level fixes it.

Existing Avatars are not re-levelled when another one is added, even though the new track changes their Talking frames (the bleed margin is relative to the loudest track). Spec §10 says auto-level re-runs only on import or Re-level.

## Caches

- Caches stay keyed by the media's sha256 (spec §2) and are never part of undo. Import already starts loudness, peaks, lip sync (when Rhubarb is available) and video proxies in the background.
- The Episode page keeps its loaded Characters and caches in step with the editor's **current document**, not the document it opened (`missingResources`). After any commit, undo, redo or autosave restore, a Character or Speaker sha256 that isn't loaded yet is fetched, and the cache poll and the `media-progress` listener include it. A `media-progress` event for a sha256 the page hasn't loaded yet is kept when the document uses it.
- Removing an Avatar, or undoing its add, leaves its cache files alone. A later redo or a re-import finds them still valid.
- Checkpoints already handle this: `invalidation` drops every Avatar's checkpoints from frame 0 when the set or order of Avatars changes, or when any Speaker's media changes.

## Removing an Avatar or replacing its recording

- **Remove Avatar** (in the Inspector, and in the right-click menu of that Avatar's lanes) deletes the Avatar with all its markers and ranges, as one undo step and without a confirmation, because Ctrl+Z restores everything. A hint says "Removed <name>. Ctrl+Z to undo." Its media entry stays in the table, so it can be chosen again.
- **Replace recording…** (Inspector) imports or picks another unused recording and points `speaker.media` at it, as one undo step. Spec §4: Mute-mouth ranges and every marker stay at their frames, and the cues and loudness come from the new file. A pinned noise floor is dropped (it was the old file's). If the length changed, a hint warns that the ranges may be misplaced. The gain is levelled again as on add, unless it was set by hand (spec §10, ADR 0003).
- **Removing imported media:** a file that nothing uses can be removed from the palette (one undo step). Removing media that a clip or Avatar uses is refused, with a hint naming the user.

## Files on disk

A file in `media/` that no saved or autosaved document refers to stays until the Episode is deleted, in v1. This is safe with undo, autosave restore and Shorts (which copy their own media). The cost is disk space for imports that were abandoned. A "Remove unused files" action that moves such files to `.trash/` could come later without changing this design.

## UI

- Palette: a **Media** section with **Import…**, a drop zone (the whole palette), the uploads in progress, Recordings (with the Avatar that uses each, or "unused") and Images and video, each unused file with a remove button.
- Header: an **Add Avatar…** button. A new Episode with no Avatars shows it in the middle of the timeline: "Add an Avatar to start: a Character, a Pose and its recording."
- Inspector, in the Avatar section: Name, the Speaker track's file, **Replace recording…** and **Remove Avatar**.
- Timeline: a new Avatar's Voice and Lip sync lanes say "Preparing waveform…" and "Preparing lip sync…" until their caches arrive. The Episode length updates when the first Speaker track is added.
