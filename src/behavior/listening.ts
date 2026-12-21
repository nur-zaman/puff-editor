// Listening inputs for every Avatar of an Episode (build spec §5): who is listening, how long
// someone else has been Talking, and where a listener looks when a turn starts.
export const TURN_SILENCE_FRAMES = 45;   // a turn starts after ≥1.5 s in which no one Talked
export const RELEASE_FRAMES = 30;        // the listener looks back ~1 s after the talking stops
export const MIN_BIAS = 0.3;             // even a close neighbour gets a visible turn
/** Pauses up to this long don't end another Avatar's talk run (for nods): ~0.67 s (#107). */
export const BRIDGE_FRAMES = 20;

export interface ListeningAvatar { x: number; flip: boolean; listeningReactions: boolean }
export interface ListeningOutput {
  listening: Uint8Array;
  /** Frames since another Avatar's talk run began, pauses up to BRIDGE_FRAMES included; 0 outside one. */
  otherTalkRun: Uint32Array;
  listenBias: Float32Array;
}

/**
 * @param talking   per Avatar, per frame: Talking (0/1)
 * @param loudness  per Avatar, per frame: level in dB (to find the loudest talker)
 * @param avatars   Layout x (output px of the Pose anchor), flip, and the reactions toggle
 * @param width     output width in px
 */
export function listeningInputs(talking: ArrayLike<number>[], loudness: ArrayLike<number>[], avatars: ListeningAvatar[], width: number, length: number): ListeningOutput[] {
  const n = avatars.length;
  const out = avatars.map(() => ({ listening: new Uint8Array(length), otherTalkRun: new Uint32Array(length), listenBias: new Float32Array(length).fill(NaN) }));
  const talks = (i: number, f: number) => !!talking[i]?.[f];
  let silence = TURN_SILENCE_FRAMES, sinceTalk = Infinity, target = -1, targetQuiet = 0;
  const runs = new Array<number>(n).fill(0), gaps = new Array<number>(n).fill(0);
  for (let f = 0; f < length; f++) {
    let anyTalk = false;
    for (let i = 0; i < n; i++) if (talks(i, f)) anyTalk = true;
    const loudest = () => {
      let best = -1;
      for (let i = 0; i < n; i++) if (talks(i, f) && (best < 0 || (loudness[i]?.[f] ?? -Infinity) > (loudness[best]?.[f] ?? -Infinity))) best = i;
      return best;
    };
    if (anyTalk) {
      // a turn start, or talking after the listeners were released: look at the loudest talker
      if (silence >= TURN_SILENCE_FRAMES || target < 0) target = loudest();
      silence = 0; sinceTalk = 0;
    } else { silence++; sinceTalk++; }
    if (target >= 0) targetQuiet = talks(target, f) ? 0 : targetQuiet + 1;
    // a handover: the talker looked at has been quiet ~1 s while someone else talks
    if (anyTalk && target >= 0 && targetQuiet > RELEASE_FRAMES) { target = loudest(); targetQuiet = 0; }
    if (sinceTalk > RELEASE_FRAMES) target = -1;
    for (let i = 0; i < n; i++) {
      let other = false;
      for (let j = 0; j < n; j++) if (j !== i && talks(j, f)) other = true;
      // natural pauses inside a turn keep the run going: it ends after BRIDGE_FRAMES of quiet
      if (other) { runs[i]++; gaps[i] = 0; } else if (runs[i] > 0 && gaps[i] < BRIDGE_FRAMES) { runs[i]++; gaps[i]++; } else runs[i] = 0;
      out[i].otherTalkRun[f] = runs[i];
      out[i].listening[f] = other && !talks(i, f) ? 1 : 0;
      if (target >= 0 && target !== i && !talks(i, f) && avatars[i].listeningReactions) {
        const dx = avatars[target].x - avatars[i].x;
        let bias = Math.max(-1, Math.min(1, dx / (width / 2)));
        if (Math.abs(bias) < MIN_BIAS) bias = dx === 0 ? 0 : Math.sign(dx) * MIN_BIAS;
        out[i].listenBias[f] = avatars[i].flip ? -bias : bias;
      }
    }
  }
  return out;
}
