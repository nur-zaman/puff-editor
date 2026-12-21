# Build-time additions to episode.json v1

The build spec fixes the `episode.json` schemaVersion 1 layout. Building it needed a few details the spec leaves open. They are recorded here because they touch the on-disk format; all are optional or additive, so files without them stay valid and no migration is needed.

- **`speaker.volumeSetByHand`** (optional boolean). Auto-level must "never overwrite a gain set by hand" (spec §10), which needs to be known after a reload. It is set when the owner edits the volume, and cleared by **Re-level**. Absent means the gain came from auto-level.
- **New Episodes start with two empty Overlay lanes** (`overlays: [[], []]`), matching the spec's example; more lanes can be added.
- **Autosave restore:** opening an Episode reads `episode.json`. When `episode.autosave.json` is newer, the editor offers to restore it instead of loading it silently. An explicit save deletes the autosave.
- **Backup on upgrade:** the copy made before the first upgraded save is `episode.json.bak`, written once and never overwritten.
