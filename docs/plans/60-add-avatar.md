# Plan: Add Avatar and Media import (#60)

The design is [ADR 0008](../adr/0008-add-avatar-and-import-media.md) (proposed). This plan assumes its recommended options. Steps that depend on an open question are marked with its letter.

## Before building: what the stacked PRs change

| PR | Touches | Effect on this work |
|---|---|---|
| #84 → #85 → #86 → #88 → #89 → #91 → #92 → #94 (one stack) | `Editor.tsx`, `Palette.tsx`, `Inspector.tsx`, `keys.ts`, `dismiss.ts`, `save-status.ts`, `scene/layout.ts`, `timeline.css` | Palette gains `onAdd` and focusable chips (#89). `keyPlace` ignores keys inside `[role="dialog"]` (#85). `useDismiss` closes popups on Escape or a click outside (#86). Tab moves focus, and `[`/`]` switch the target (#89). `builtInPresets` with "Side by side" (#94). |
| #90 → #93 | `Inspector.tsx`, `StageOverlay.tsx`, `Editor.tsx` (one line) | Overlay box fields; Avatar names on preview handles. |
| #87 | `episode/validate.ts` | A duplicate-id error names what already uses the id. |
| #82 | `server/workspace/http.ts`, `media/pipeline.ts`, `EpisodePage.tsx`, new `MediaErrors.tsx` | Tool errors reach the client; `cache-status` returns `errors`; a missing-tool banner. |
| #81, #83 | `timeline/edit.ts` | Default Overlay box, Background loop default. |

**Sequencing:** branch `build/60-add-avatar` from main **after #94, #93, #87 and #82 merge**. Every one of them edits `Editor.tsx`, `Inspector.tsx`, `Palette.tsx` or `EpisodePage.tsx`, and this work changes all four. If they haven't merged when the build starts, stack on #94 ("Based on #94") and rebase onto #93 and #82 when they land. Nothing here changes `validate.ts` except the optional `name` field (question 2), which sits next to #87's id check without conflicting.

## Steps (each its own commit)

### 1. Model (pure, unit-tested)
- `src/episode/types.ts`: `Avatar.name?: string` (question 2, option A).
- `src/episode/validate.ts`: `name` is a non-empty string when present.
- `src/episode/avatars.ts` (new):
  - `newAvatar(doc, {characterId, poseId, speakerMedia, name?, layout, random})`;
  - `addAvatar(doc, avatar, mediaEntry?)`: adds the media key too when it's new, refuses a Speaker media already used by another Avatar;
  - `removeAvatar(doc, id)`;
  - `replaceSpeaker(doc, id, mediaKey)`: returns `{episode, lengthChanged}` for the warning;
  - `addMedia(doc, entry)`: a new key from `newId(episodeIds(doc))`;
  - `removeMedia(doc, key)`: refuses media in use and names the user;
  - `unusedAudio(doc)`.
- `src/timeline/data.ts`: `avatarNames` prefers `avatar.name`.
- `src/scene/layout.ts`: `placeNewAvatar(existing: AvatarLayout[], art: ArtInfo | null, width, height)` puts the anchor in the widest free gap, at most 90% of the frame height, never above scale 1 (question 5).
- `src/episode/history.ts`: `amend(next, since)` replaces the present only if it is still `since`; otherwise it commits.

### 2. Editor resources follow the document
- `src/timeline/EpisodePage.tsx` keeps `characters` and `caches` for the Characters and Speaker sha256s of the **current** document. The Editor reports its document (`onDocument(doc)`). The page fetches what's missing (`loadCharacter`, `loadSpeakerCache`) and adds new sha256s to the `media-progress` listener and the cache poll. The `reload` merge must accept a sha256 it hasn't seen yet. Today it drops it (`if (!d || !old) return d`).
- This also fixes an autosave restore that brings in an Avatar the page didn't load.

### 3. Import client
- `src/timeline/import.ts` (new): `importFile(episodeId, file, token, onProgress)` with `XMLHttpRequest` to `POST /api/episodes/<id>/media?name=`. It resolves to the `MediaEntry` and rejects with the server's `error`.
- `src/timeline/useImports.ts` (new): the uploads in flight per file (name, upload %, then cache % from `media-progress` by sha256), for the palette and the dialog.

### 4. UI
- `Palette.tsx`: **Import…** button (hidden `<input type="file" multiple>`), a drop zone for `dataTransfer.files`, and media grouped as Audio, Images and Video with progress. Unused visual media gets a remove action.
- `Timeline.tsx` / `Editor.tsx`: a file drop on a Background or Overlay lane imports the file, then calls `add(...)` at the drop frame. Audio dropped on a lane gets a hint.
- `src/timeline/AddAvatarDialog.tsx` (new): `role="dialog"`, `useDismiss`, Character list from `GET /api/library` with built Poses only, Pose thumbnails, Speaker track (unused audio or Import/drop), Name. On OK, one commit. It reads `rig.json` for the art size used by `placeNewAvatar`.
- `Editor.tsx`:
  - an **Add Avatar** button;
  - an empty-Episode call to action;
  - the target moves to the new Avatar;
  - auto-level when the loudness arrives (`pendingLevel` set, `amend` the add step, question 4);
  - Remove Avatar in the lane context menu.
- `Inspector.tsx`, Avatar section: Name field, **Replace recording…** (the same picker as the dialog's Speaker field) and **Remove Avatar**.
- `timeline.css`: dialog, drop zone and progress.

### 5. Server
- No new routes in the recommended design. Small changes:
  - `POST /api/episodes/<id>/media`: a `Content-Length` over a limit (for example 4 GB) gives 413. An empty body gives 400 before ffprobe runs (check what it does today first).
  - The `media-progress` event already carries `episodeId` and `sha256`.
- Optional (question 6, option B, later): `POST /api/episodes/<id>/media/sweep` moves files that neither `episode.json` nor `episode.autosave.json` uses to `.trash/`.

### 6. Docs
- `docs/build-spec.md` §2: the optional Avatar `name`, and ids are made by the editor. §8: Import, Add Avatar, Remove and Replace in the Interactions list.
- Mark ADR 0008 `accepted`, with the chosen options only.
- `docs/agents/app-test-handover.md` (#79): replace the hand-written `episode.json` recipe with the UI flow.

## Tests

**Unit (`tests/`):**
- `avatars.test.ts`:
  - ids never collide with media keys or other ids (the #73 case);
  - adding with a new media entry is one document change;
  - removing an Avatar keeps its media;
  - replacing keeps Mute-mouth ranges and markers and reports a changed length;
  - a Speaker media already used is refused;
  - `removeMedia` refuses media in use.
- `layout.test.ts`: `placeNewAvatar` for 0, 1 and 3 existing Avatars, a flipped neighbour, and no art info.
- `history.test.ts`: `amend` replaces the present only while it is unchanged, and undo then removes Avatar and gain together.
- `level.test.ts` (or extend `audio-mix.test.ts`): auto-level on arrival skips a gain set by hand.
- `episode-model.test.ts`: `name` is validated, and a file without it stays valid.
- `import-pipeline.test.ts`: the 413 and empty-body cases.
- `editor.test.ts` or a new `episode-resources.test.ts`: the page's resource diff (which Characters and sha256s to fetch for a document).

**e2e (`e2e/`, isolated Workspace):**
- `add-avatar.spec.ts` (new), starting from an empty Episode with the sample Character in the Library:
  - **Add Avatar**: pick the Character and Pose, import a short WAV through the file chooser, then OK. A Voice lane appears, the waveform and lip sync fill in (Rhubarb from `PUFF_RHUBARB`), the volume changes from 0 dB, and Save gives 200.
  - Reload: the Avatar and its media are still there.
  - A second Avatar from the same Character lands beside the first without overlapping it. Names differ, or are numbered.
  - Ctrl+Z removes the second Avatar in one step.
  - Remove Avatar, then undo: markers return.
  - Replace recording: the waveform changes, and a hint appears for a different length.
  - Import a PNG by dropping it on the palette (`DataTransfer` with a `File` in `page.evaluate`), then drop it on the Background lane. The clip appears.
  - A read-only second tab: Import and Add Avatar are disabled.
- Extend `timeline-edit.spec.ts`: dropping a file straight on an Overlay lane imports and places it.
- Real-browser check, as the brief requires: run the #60 repro on `work/test-workspace` (a new Episode, two Avatars added from the UI, play and save) on the assigned manual port.

All checks from `CLAUDE.md` must pass: lint, test, build, e2e on the assigned ports, plus the two Python test scripts if anything under `tools/` changes (nothing is expected to).

## Size

About 900–1200 lines with tests. Steps 1–3 can be one PR and step 4 a second, stacked on it, if the owner prefers smaller reviews.
