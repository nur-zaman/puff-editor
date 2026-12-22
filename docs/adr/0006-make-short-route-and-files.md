# Make short from range: one route, a new Episode folder with sliced caches

`POST /api/episodes/<parent>/short {id, inFrame, outFrame, episode?}` makes a Short as spec §12 describes. It returns `201 {id, warnings}`. `episode` is the editor's current document, so unsaved edits are included, as with a render job. Without it, the saved `episode.json` is used. The parent's lock isn't needed, because the parent is only read.

What lands on disk:

- **The folder is claimed, then filled.** `episodes/<id>/` is created with an exclusive `mkdir`, and an id that exists gives 409. The Short is built inside it and `episode.json` is written last, so a half-made folder is never listed as an Episode. A failure removes the folder.
  - Building elsewhere and renaming the folder into place was tried first. On Windows the rename failed with EPERM while a scanner still held the new files.
- **Media paths** in the document must stay inside the parent's Episode folder (relative, no `..`). Anything else is refused with 400 before a file is read or written.
- **Speaker tracks** are trimmed with `atrim` to `[in, out)` at the sample, into `media/<name>.wav` as 24-bit PCM, which keeps a 24-bit source's precision. Two tracks with one stem get `-2`, `-3`… suffixes. Each keeps its parent media key, so the Short's media table uses the same keys.
- **Only the parent's loudness is waited for.** If it is missing it is made then, in one decode pass. Rhubarb on the whole parent track is not waited for.
- **Lip sync** comes from the parent's cue cache for that track: it is sliced, shifted to 0 and written under the new WAV's hash, so Rhubarb doesn't run again. If the parent has no cues yet, the Short makes its own when opened, and a warning says so.
- **Loudness and peaks** are not copied. Opening the Short analyses its trimmed WAV. Frame windows line up because `in` is a whole frame.
- **Noise floor:** `speaker.noiseFloorDb` is pinned to the parent's computed floor, from the parent's loudness cache. A floor already pinned in the parent stays.
- **Background and Overlay files** used in the range are copied whole, with a video's proxy if it has one. A file missing from the parent is reported, not fatal, because the parent shows nothing for it either.
- **Defaults spec §12 leaves open:**
  - `behaviorOffsetFrames` is the parent's offset plus `in`, so a Short of a Short still counts from the original's frame 0.
  - The side-by-side Layout fits each Pose's art (image size × Library align scale) into its slot. All Avatars share one scale (#104): the largest parent scale, or less so that every Avatar fits.
  - Boxed Overlays shrink only when they don't fit inside 5% margins.
