// Preview audio and the master clock (spec §9). The AudioContext's time is the clock. Each Speaker
// track is decoded in chunks just ahead of the playhead with Mediabunny's AudioBufferSink (never
// whole: 30 min of float audio is ~690 MB a track) and scheduled into the track's gain, then a
// master peak limiter. No −14 LUFS gain in preview (§10).
import { ALL_FORMATS, AudioBufferSink, Input, UrlSource } from 'mediabunny';
import type { Episode } from '../episode/types';

export const FPS = 30;
/** How far ahead of the clock audio is decoded and scheduled. */
const AHEAD_S = 2;
/** A scrub grain: about one frame of the mix. */
export const GRAIN_S = 0.033;
/** Audio plays at 1× and 2× forward; faster and reverse are silent (§9). */
export const audible = (rate: number) => rate === 1 || rate === 2;
export const dbToGain = (db: number) => Math.pow(10, db / 20);

interface Track { key: string; url: string; sink: Promise<AudioBufferSink | null>; gain: GainNode; input: Input | null }

export class PreviewAudio {
  readonly ctx: AudioContext;
  private limiter: DynamicsCompressorNode;
  private tracks = new Map<string, Track>();
  private sources = new Set<AudioBufferSourceNode>();
  private session = 0;
  private origin = { frame: 0, time: 0, rate: 0 };
  /** Chunks scheduled since the last start (for the e2e). */
  scheduled = 0;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    // a brick-wall-ish peak limiter: fast attack, high ratio, just under full scale
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.1;
    this.limiter.connect(this.ctx.destination);
  }

  /** One track per Avatar: its Speaker media at its volume. Re-opens only what changed. */
  setTracks(episodeId: string, episode: Episode) {
    const wanted = new Map<string, { url: string; volumeDb: number }>();
    for (const a of episode.avatars) {
      const media = episode.media[a.speaker.media];
      if (!media) continue;
      const url = `/files/episodes/${encodeURIComponent(episodeId)}/${media.file.split('/').map(encodeURIComponent).join('/')}`;
      wanted.set(a.id, { url, volumeDb: a.speaker.volumeDb });
    }
    for (const [key, t] of this.tracks) if (wanted.get(key)?.url !== t.url) { t.gain.disconnect(); t.input?.dispose(); this.tracks.delete(key); }
    for (const [key, w] of wanted) {
      let t = this.tracks.get(key);
      if (!t) {
        const gain = this.ctx.createGain();
        gain.connect(this.limiter);
        const input = new Input({ source: new UrlSource(w.url), formats: ALL_FORMATS });
        const sink = input.getPrimaryAudioTrack().then(track => track ? new AudioBufferSink(track) : null).catch(() => null);
        t = { key, url: w.url, sink, gain, input };
        this.tracks.set(key, t);
        // a track added during playback joins at the clock's position
        const { frame, time, rate } = this.origin;
        if (audible(rate)) void this.feed(t, this.session, frame / FPS, time, rate);
      }
      t.gain.gain.setTargetAtTime(dbToGain(w.volumeDb), this.ctx.currentTime, 0.02);
    }
  }

  /** The clock's frame (fractional): startFrame + (ctx.currentTime − ctxStart) × 30 × rate. */
  frame(): number {
    const { frame, time, rate } = this.origin;
    return frame + Math.max(0, this.ctx.currentTime - time) * FPS * rate;
  }

  /** Starts the clock at `frame` and, at 1× or 2×, the audio. */
  start(frame: number, rate: number) {
    this.stop();
    if (this.ctx.state !== 'running') void this.ctx.resume();
    const session = ++this.session;
    const time = this.ctx.currentTime + 0.03;           // a little lead so the first chunk is on time
    this.origin = { frame, time, rate };
    this.scheduled = 0;
    if (!audible(rate)) return;
    for (const t of this.tracks.values()) void this.feed(t, session, frame / FPS, time, rate);
  }

  /** Stops the audio; the clock holds still. */
  stop() {
    this.session++;
    this.origin = { frame: this.frame(), time: this.ctx.currentTime, rate: 0 };
    for (const s of this.sources) { try { s.stop(); } catch { /* not started */ } s.disconnect(); }
    this.sources.clear();
  }

  /** Plays ~33 ms of the mix at `frame` (scrubbing and arrow steps). */
  async grain(frame: number) {
    if (this.ctx.state !== 'running') void this.ctx.resume();
    const at = frame / FPS, when = this.ctx.currentTime + 0.005;
    await Promise.all([...this.tracks.values()].map(async t => {
      const sink = await t.sink;
      const chunk = await sink?.getBuffer(at).catch(() => null);
      if (!chunk || at >= chunk.timestamp + chunk.duration) return;
      const src = this.ctx.createBufferSource();
      src.buffer = chunk.buffer;
      src.connect(t.gain);
      src.start(when, at - chunk.timestamp, GRAIN_S);
    }));
  }

  /** Decodes one track chunk by chunk from `from` s, scheduling each, staying AHEAD_S ahead. */
  private async feed(t: Track, session: number, from: number, time: number, rate: number) {
    const sink = await t.sink;
    if (!sink || session !== this.session) return;
    try {
      for await (const chunk of sink.buffers(from)) {
        if (session !== this.session) return;
        const offset = Math.max(0, from - chunk.timestamp);
        const when = time + (chunk.timestamp + offset - from) / rate;
        while (when - this.ctx.currentTime > AHEAD_S) {
          await new Promise(done => setTimeout(done, 100));
          if (session !== this.session) return;
        }
        const late = Math.max(0, this.ctx.currentTime - when);
        if (offset + late * rate >= chunk.duration) continue;
        const src = this.ctx.createBufferSource();
        src.buffer = chunk.buffer;
        src.playbackRate.value = rate;
        src.connect(t.gain);
        src.onended = () => { this.sources.delete(src); src.disconnect(); };
        src.start(when + late, offset + late * rate);
        this.sources.add(src);
        this.scheduled++;
      }
    } catch { /* a broken track stays silent; the clock carries on */ }
  }

  close() { this.stop(); for (const t of this.tracks.values()) t.input?.dispose(); void this.ctx.close(); }
}
