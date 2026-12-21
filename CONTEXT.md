# Puff Editor: Glossary

**Episode**: one editing project that produces one video: speaker tracks, avatars, timeline and layout. A Short is also an Episode, in 9:16.

**Character**: a person's on-screen identity (e.g. me, my friend). Groups one or more Poses.

**Pose**: one drawn and rigged illustration of a Character (standing, sitting…). Each Pose is a separate rigged avatar project. All Poses share the same parameters, so lip sync and expressions carry across them.

**Pose alignment**: where a Pose sits relative to its Character's other Poses (an anchor point and a scale), set once in the Library so switching Poses doesn't make the Character jump. The Layout positions this anchor.

**Library**: the shared collection of Characters and their Poses, used by every Episode. Fixing a Pose in the Library changes it in every Episode that uses it.

**Workspace**: the one folder that holds the Library and all Episodes. The app opens a single Workspace at a time.

**Avatar**: a Character placed in an Episode. It has a current Pose, a position, scale and flip from the Layout, and is driven by one Speaker track.

**Media**: a file imported into an Episode: a recording used as a Speaker track, or an image or video used by Background and Overlay clips. Importing copies the file into the Episode, so it never changes afterwards, even if the original does.
_Avoid_: asset, upload, source file

**Import**: bringing a file from outside the Workspace into an Episode as Media. Imported Media is in use only once it is chosen as an Avatar's Speaker track or placed as a clip.
_Avoid_: upload, add file

**Speaker track**: the recorded audio file of one person. One per Avatar, with its own volume, which is set automatically on import so the voices sound equally loud. The final audio is the speaker tracks mixed at their volumes.

**Lip sync**: mouth shapes over time, generated automatically once per Speaker track and closed wherever that track isn't Talking. Never hand-edited: it is adjusted only through the bleed gate settings and Mute-mouth ranges.

**Mute-mouth range**: a timeline range in which the Avatar's mouth ignores its Lip sync (coughs, laughs) and follows only its Expressions and Motions. Ranges on one Avatar never overlap: touching ones merge.

**Motion**: a predefined one-shot animation (nod, tilt, wink, greet…) placed as a marker; plays once.

**Expression range**: a timeline range during which an Avatar holds an expression (smile, shy…), blending in and out at the edges.

**Pose switch**: a point on the timeline where an Avatar changes to another Pose, with a cut or a crossfade that begins at the switch point. The Pose holds until the next switch; an Avatar starts in its initial Pose.

**Idle behavior**: automatic motion with no markers: blinking, breathing, small sway, and occasional seeded random idle motions. It always gives way to a Motion, Expression range or Pose switch placed by hand, and editing a marker never reshuffles it elsewhere.

**Listening reaction**: an automatic glance toward the talking Avatar (by its place in the Layout) plus an occasional small nod, while an Avatar is not Talking and another one is.

**Talking**: a Speaker track counts as talking while it is clearly above its own background noise and not much quieter than the loudest track, so mic bleed from the other person doesn't count. Mute-mouth ranges don't change it.

**Background track**: a timeline track of still images or videos filling the frame behind everything; shorter videos loop.

**Overlay**: an image or video clip on the timeline, placed as a box *above* Avatars, a box *behind* Avatars, or a fullscreen *cutaway*. Muted.

**Layout**: the fixed placement of Avatars in the frame for a whole Episode; can be saved as a Layout preset.

**Short**: a separate 9:16 Episode created from an in/out range of another Episode, carrying that range's audio, lip sync and markers.

**Episode render**: the finished video: 1080p, 30 fps, MP4, rendered offline frame by frame. Its audio is brought to a fixed loudness target, the level YouTube expects.

**Alpha export**: an avatars-only render with a transparent background (ProRes 4444) for finishing in DaVinci Resolve. Carries the mixed speaker audio at the track volumes, without the loudness target, so final loudness is set in Resolve.

**Render job**: one queued Episode render or Alpha export. It works from a snapshot of the Episode taken when the job starts, so later edits don't change it, and a cancelled or interrupted job can be resumed. Jobs run one at a time.

**Range render**: a Render job covering only an in/out range of an Episode, for quick checks. Unlike a Short, it creates no new Episode.
