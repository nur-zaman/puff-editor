// Names of the per-Episode cache files (spec §2), shared by the server that writes them and
// the browser that reads them through /files/episodes/<id>/.
export const RHUBARB_VERSION = '1.14.0';
export type CacheKind = 'lipsync' | 'loudness' | 'peaks' | 'proxy';
export const cacheFile = (sha: string, kind: CacheKind) => ({
  lipsync: `cache/lipsync/${sha}.rhubarb-${RHUBARB_VERSION}.json`,
  loudness: `cache/loudness/${sha}.k30.json`,
  peaks: `cache/peaks/${sha}.json`,
  proxy: `cache/proxy/${sha}.mp4`,
})[kind];

/** The lip sync cache: Rhubarb's cues (seconds) and its version. */
export interface LipsyncCache { rhubarb: string; duration: number | null; mouthCues: { start: number; end: number; value: string }[] }
/** Waveform peaks: per level, interleaved min/max per bucket, quantised to −127…127. */
export interface PeakLevel { perSecond: number; minMax: number[] }
export interface PeaksCache { levels: PeakLevel[] }
export interface LoudnessCache { fps: number; db: number[] }
