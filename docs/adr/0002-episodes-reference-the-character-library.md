# Episodes reference the shared Character library, not a snapshot

Characters and their Poses live once in the workspace's `library/`, and an Episode refers to them by `characterId` + `poseId` instead of copying the rig into its own folder. We chose this so a rig fix (a better mouth, a repaired mesh) improves every Episode at once and avoids duplicating tens of MB per Episode. The cost: re-rendering an old Episode uses today's rig, so it may no longer match the video that was published. Media, by contrast, *is* copied into each Episode folder. Recordings and clips never change after import, but rigs are expected to keep improving.

## Considered Options

- **Snapshot the Pose folders into each Episode**: old Episodes stay frozen and reproducible, but rig fixes don't propagate, and every Episode carries its own copy of every rig.
