# Handover: use and test the Episode editor and timeline

You are testing Puff Editor as a real user would. The focus is the **video editor**: the Episode page with its timeline, preview, Inspector, Layout, Render and Make short. Use the app in a real browser, take it from an empty Episode to a rendered video, and write down everything that is missing, broken or confusing.

This is a **testing and reporting** job, not a building job. Don't fix anything unless a step says so. Your output is a findings report plus GitHub issues.

## Rules

- **No attribution.** Never add Claude or AI attribution anywhere: commits, issues, comments or files. No `Co-Authored-By`, no "Generated with".
- **Local data stays local.** User images, audio and every derived file stay in the Workspace on this machine. Don't upload them, attach them to issues or send them to any external service. Screenshots of the UI may go in issues only when they show no user artwork. If one does, describe it in words instead.
- **Don't stage data folders.** Never stage `workspace/`, `projects/`, `work/` or `vendor/`.
- **No fakes.** Report only what you actually ran and saw. If you couldn't test something, say so and say why.
- **Ambiguity:** pick the simplest reading, note it in the report, and carry on. Nobody will answer questions.

## Setup

1. Run `start.bat` from the repo root, or `npm run setup` then `npm run dev`. The app is served at http://127.0.0.1:5173.
2. The default Workspace is `workspace/`. It is seeded with one Character, `my-avatar`, with a Pose `default`. To keep your test data apart, start with `start.bat work\test-workspace` (or set `PUFF_WORKSPACE`).
3. The tools need ffmpeg on the PATH, and Rhubarb in `vendor/rhubarb/` for lip sync. `start.bat` downloads Rhubarb.
4. Pages:
   - `/` is the home page: Episodes, the Character Library, New Episode / New Character, and trash.
   - `/episode/<id>` is the Episode editor, which is the focus of this test.
   - `/library/<characterId>` is the Character page: Poses and alignment.
   - `/rig` is the rig editor. It is out of scope here.
   - `/render` is the render runner tab. It opens by itself when you render.

## Known missing feature: you can't add an Avatar (start here)

**Confirmed:** the editor has no way to put a person into an Episode. **New Episode** creates an empty Episode (1920×1080, no Avatars, no media), and nothing in the UI adds:

- **An Avatar.** There is no way to pick a Character and starting Pose and link them to a person.
- **A Speaker track.** There is no upload or drop for a person's recording, although the server already has `POST /api/episodes/<id>/media?name=<file>`. That route needs the Episode lock, and no UI calls it.
- **Background and Overlay media.** There is no way to import images or videos. The palette only lists media already in the Episode.
- **Removing an Avatar** or **replacing its recording.**

Because of this, a fresh Episode can't be tested at all, since its timeline has no lanes. File this first, as a single issue, "Add Avatar and media import in the Episode editor", with what you saw and the expected flow:

1. Pick a Character and a starting Pose, and drop or choose that person's audio file.
2. The server copies the file, hashes it, and builds loudness, waveform and lip sync.
3. The Avatar is placed side by side with the others, and its volume is levelled automatically.
4. The same import adds images and videos to the palette for Backgrounds and Overlays.
5. Avatars can be removed and their recordings replaced.

### Workaround so you can test everything else

Build a test Episode by hand. Use real audio (two short WAV or M4A recordings of different people talking, 30–120 s each) and one or two PNG/JPG images. Then:

1. On the home page, create an Episode called `handtest`. Close its editor tab.
2. Copy the files into `<workspace>/episodes/handtest/media/`.
3. For each file, get its sha256 and duration:
   - PowerShell: `(Get-FileHash <file> -Algorithm SHA256).Hash.ToLower()`
   - Duration: `ffprobe -v error -show_entries format=duration -of csv=p=0 <file>`
   - `durationFrames` is `ceil(seconds × 30)`. Still images use 0, and need `width` and `height` in px.
4. Edit `<workspace>/episodes/handtest/episode.json`:
   - Under `media`, add one entry per file: `"nur": { "file": "media/nur.wav", "kind": "audio", "sha256": "<hash>", "durationFrames": <n> }`. `kind` is `audio`, `video` or `image`.
   - Under `avatars`, add one entry per person:
     ```json
     { "id": "nur-av", "characterId": "my-avatar", "initialPoseId": "default", "seed": 1,
       "idleMotions": true, "listeningReactions": true,
       "speaker": { "media": "nur", "volumeDb": 0 },
       "layout": { "x": 640, "y": 1080, "scale": 1, "flip": false },
       "motions": [], "expressions": [], "poseSwitches": [], "muteMouth": [] }
     ```
     Give the second person `x: 1280` and `flip: true`. Ids must be unique across the whole file, media keys included, so an Avatar can't reuse its media key as its id.
   - If a second Character exists, use it for the second person. Otherwise both can use `my-avatar`.
5. Open `/episode/handtest`. The loudness, waveform and lip sync caches should build by themselves, with progress on the timeline. If they don't, that is a finding.

Write down how long this took and every point where you got stuck. That's the evidence for how much the missing feature costs a user.

## What to test (Episode editor and timeline)

Work through each area. For every item, note **works / broken / missing / confusing**, with steps to reproduce and what you expected. Save UI screenshots under `work/app-test/` (git-ignored) to support your notes.

1. **Opening and the lock.**
   - Open the Episode in a second tab: it should be read-only, with a banner and a "take over" button.
   - Take over: the first tab should turn read-only.
   - Close the tab with unsaved changes: is there a warning?
2. **Timeline display.**
   - Lanes are grouped by type: Voice, Lip sync, Motions, Expressions, Pose, Mute-mouth, Overlays, Background.
   - Check the waveform, the lip sync strip and the overview bar.
   - Zoom with `+`, `-` and `\` (fit), and with the wheel or the buttons.
   - Collapse and expand lane groups.
   - Check that the timecode matches the audio.
3. **Transport.**
   - Space plays and pauses. J/K/L shuttle, and pressing them again changes the speed.
   - ←/→ step one frame, and Shift steps one second. ↑/↓ jump to edit points.
   - Home and End. I and O set marks; Esc clears them. Ctrl+L loops: does Chrome grab the key?
   - Does playback stay in sync with the audio over a full minute? Does a "dropping frames" warning appear, and when?
4. **Adding items.**
   - Drag Motions, Expressions, Poses and Mute-mouth from the palette onto lanes.
   - Keys: M (Motion at the playhead), E (Expression over the I/O range), U (Mute-mouth), P (Pose switch), and 1–6 to choose or retype the Motion.
   - Tab changes the target Avatar. Do items land on the right Avatar?
5. **Editing items.**
   - Select, move, resize edges, split with S, delete with Delete or Backspace.
   - Check snapping to the playhead, item edges and marks.
   - Check the context menu.
   - Edit every item type in the Inspector: Expression fades and intensity, Pose switch cut or crossfade and its length, Motion kind.
6. **Avatar settings in the Inspector.**
   - Idle motions, listening reactions, Seed and Reroll, Volume, Re-level, Talking gate (Bleed margin and Advanced).
   - Layout X/Y/Scale/Flip.
   - Does each change show in the preview straight away?
7. **Preview and Layout.**
   - While paused, drag an Avatar to move it, drag its corner to scale it, and use ⇋ to flip it. Each should be one undo step.
   - Move and resize a boxed Overlay.
   - Layout ▾: save a preset, apply it and delete it.
   - Does lip sync look right on your real audio? Does the listener stay quiet? Note the gate values you'd change.
8. **Background and Overlay clips** (after you've added image media by hand):
   - Drag images to the Background and Overlay lanes.
   - Try the placements: above, behind, and cutaway.
   - Check loop and hold, and crossfades between Background clips.
   - Is any clip property missing from the Inspector?
9. **Undo, save and autosave.**
   - Undo and redo across every kind of edit.
   - Ctrl+S saves. Reload the page: offered an autosave, does Restore work? Does the save status ("Unsaved changes" / "Saved") stay accurate?
10. **Render.**
    - Render ▾ → MP4 of the whole Episode, then an Alpha render of an I→O range.
    - A `/render` tab opens. Watch progress, Cancel and Resume.
    - Open the files from `<workspace>/episodes/<id>/renders/`. Check that picture and sound match the preview, that lip sync stays aligned, and that the audio levels are even.
    - Note the speed (fps) for your machine.
11. **Make short.**
    - Set I and O around a 15–40 s exchange, then use Make short… and open the new Short.
    - Check the 1080×1920 framing (side by side), that the waveforms and lip sync are present, and that the audio is cut on the frame.
    - Render the Short.
12. **General.**
    - Keyboard-only use, focus visibility and labels.
    - Error messages when ffmpeg or Rhubarb is missing.
    - Behaviour at a narrow window width.
    - Long Episodes: is a 10+ minute recording still responsive?

## How to report

1. **Issues.** File one GitHub issue per distinct problem or missing feature with `gh issue create --label build`.
   - Use a short title and these sections: **What I did**, **What happened**, **What I expected**, **Severity** (blocker / major / minor / polish).
   - For bugs, include exact repro steps.
   - Search the open issues first and don't file duplicates.
   - The missing Add Avatar/media import feature is one issue, filed first, and marked as a blocker.
2. **Findings file.** Keep a running log in `work/app-test/findings.md`. It is git-ignored, so don't commit it.
3. **Final report.** Post it as a comment on tracking issue #20, and end the session with the same text. Include:
   - what you tested, and what you couldn't test and why;
   - the issues you filed, grouped by area and severity;
   - the top 5 problems that would stop a real user making an Episode, in order;
   - measured numbers: render fps for MP4 and Alpha, the time to build a test Episode by hand, and the cache build time for your recordings;
   - the gate values you'd suggest, with what you heard.
