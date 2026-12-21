# Puff Editor: Glossary

**Episode**: one editing project that produces one video: speaker tracks, avatars, timeline and layout. A Short is also an Episode, in 9:16.

**Character**: a person's on-screen identity (e.g. me, my friend). Groups one or more Poses.

**Pose**: one drawn and rigged illustration of a Character (standing, sitting…). Each Pose is a separate rigged avatar project. All Poses share the same parameters, so lip sync and expressions carry across them.

**Avatar**: a Character placed in an Episode. It has a current Pose, a position, scale and flip from the Layout, and is driven by one Speaker track.

**Speaker track**: the recorded audio file of one person. One per Avatar. The final audio is the speaker tracks mixed.

**Lip sync**: mouth shapes over time, generated automatically from a Speaker track. Regenerated rather than hand-edited.

**Mute-mouth range**: a timeline range in which the Avatar's mouth ignores its Lip sync (coughs, laughs).

**Motion**: a predefined one-shot animation (nod, tilt, wink, greet…) placed as a marker; plays once.

**Expression range**: a timeline range during which an Avatar holds an expression (smile, shy…), blending in and out at the edges.

**Pose switch**: a timeline range that sets which Pose an Avatar shows, entered with a cut or crossfade.

**Idle behavior**: automatic motion with no markers: blinking, breathing, small sway, and occasional seeded random idle motions.

**Listening reaction**: an automatic small nod or glance toward the speaker while an Avatar's own Speaker track is silent and another one is talking.

**Background track**: a timeline track of still images or videos filling the frame behind everything; shorter videos loop.

**Overlay**: an image or video clip on the timeline, placed as a box *above* Avatars, a box *behind* Avatars, or a fullscreen *cutaway*. Muted.

**Layout**: the fixed placement of Avatars in the frame for a whole Episode; can be saved as a Layout preset.

**Short**: a separate 9:16 Episode created from an in/out range of another Episode, carrying that range's audio, lip sync and markers.

**Episode render**: the finished video: 1080p, 30 fps, MP4, rendered offline frame by frame.

**Alpha export**: an avatars-only render with a transparent background (ProRes 4444) for finishing in DaVinci Resolve.
