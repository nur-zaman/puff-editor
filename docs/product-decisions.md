# Product decisions (grilling session, 2026-12-21)

Settled with the owner before the wayfinder map was charted. Vocabulary: see `CONTEXT.md`.

## Base
- **No existing editor fits.** Avatars use mesh-avatar-studio's own 2D format (layered PNG mesh + `rig.json` control shapes, no bones). Blender, Live2D Cubism, VTube Studio and Animaze can't load it, and re-rigging would throw away the AI-rigging advantage.
- **One-time copy** of mesh-avatar-studio (MIT), changed freely, without tracking upstream. See ADR 0001. Keep the MIT license notice and credit it in the README.
- **One app** containing both the rig editor (from upstream) and the new video editor.
- Runs in the browser with a local Node server (as mesh-studio does now). The server runs Rhubarb and ffmpeg.

## Inputs
- 1..N Avatars per Episode (varies per episode).
- One separate audio file per speaker. Mixed-file input with automatic speaker separation is later and out of scope.
- **Lip sync is phoneme-based** (Rhubarb Lip Sync, phonetic mode). Speech is English and mixed-language, so the language-independent mode is used. Mute-mouth ranges cover coughs and laughs. (Later superseded: there's no Regenerate button, and the bleed gate is tuned instead. See `build-spec.md` §4.) No hand-editing of mouth keys.
- Characters have several Poses; Pose switches go on the timeline with a cut or crossfade.
- The friend's avatar (Nurani) gets rigged later and doesn't block the editor.

## Timeline
- Per Avatar: one-shot Motions (markers) and Expression ranges. No transform keyframes.
- Automatic, no markers: blinking, breathing, small sway, seeded random idle motions, Listening reactions.
- Background track: images or videos that can cut between clips; videos loop.
- Overlays: box above Avatars, box behind Avatars, or fullscreen cutaway. Overlay audio is **muted**; the final audio is the speaker tracks mixed, with a volume per track.
- Layout: drag each Avatar once per Episode (position/scale/flip); save as presets.

## Output
- Episode render: offline frame-exact rendering, 1080p 16:9, **30 fps**, MP4 via ffmpeg. Episodes are under 30 minutes.
- Alpha export for DaVinci Resolve: ProRes 4444 with a transparent background.
- Shorts are separate 9:16 Episodes, created with "Make short from range" (audio, lip sync and markers trimmed; you redo the layout).

## Saving
- Episodes are saved as JSON files on disk next to their media, with undo/redo.

## Build order
- The first build is the **full timeline**, not a minimal slice.
