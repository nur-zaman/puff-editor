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

## Build a test Episode (start here)

Adding Avatars and importing media were built in #60 (ADR 0008). Use real audio (two short WAV or M4A recordings of different people talking, 30–120 s each) and one or two PNG/JPG images:

1. On the home page, create an Episode called `handtest`. Its editor opens with no Avatars and an **Add Avatar…** prompt in the timeline.
2. In the palette, **Import…** both recordings (or drop them on the palette). They appear under Recordings as "unused".
3. **Add Avatar…**: pick a Character, its initial Pose, one recording as the Speaker track, and a name. Repeat for the second person. Each new Avatar takes the existing Avatars' scale and goes in a free gap of the frame, or everyone is re-spaced when there is no room; use **Layout ▾ → Side by side** to re-space everyone.
4. The waveform and lip sync lanes say "Preparing…" until their caches are built, then fill in. The volume is levelled automatically once the loudness is there.
5. Import the images the same way, or drop one straight on a Background or Overlay lane.

Write down how long this took and every point where you got stuck.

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
8. **Background and Overlay clips** (after importing images):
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
   - measured numbers: render fps for MP4 and Alpha, the time to build a test Episode, and the cache build time for your recordings;
   - the gate values you'd suggest, with what you heard.
