import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { applyAutoLevel, autoLevelGain, relevelSkipped, talkingLoudness } from '../src/audio/level';
import { createEpisode } from '../src/episode/create';
import { DEFAULT_GATE, type Avatar } from '../src/episode/types';
import { computeTalking } from '../src/lipsync/talking';
import { measureMix, mixFilter, renderAlphaAudio, renderMasterAudio } from '../src/server/audio/mix';
import { analyzeAudio } from '../src/server/media/analyze';
import { userMediaScratch } from './helpers/scratch';

const SPEECH = process.env.PUFF_TEST_SPEECH || 'E:/puff-tools/lipsync-test/clip_bn.wav';
const dir = userMediaScratch('mix-');
const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args]);
const probe = (path: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_entries', 'format=duration:stream=sample_rate,channels,codec_name', path]).toString());
const ebur128 = (path: string) => {
  const err = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-']).stderr.toString();
  return { integrated: Number(/I:\s+(-?[\d.]+) LUFS/.exec(err.slice(err.lastIndexOf('Summary:')))![1]), peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(err.slice(err.lastIndexOf('Summary:')))![1]) };
};
const mono = join(dir, 'mono.wav'), stereo = join(dir, 'stereo.wav'), talky = join(dir, 'talky.wav');
beforeAll(() => {
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2', mono);
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=4', '-ac', '2', stereo);
  // 1 s bursts of tone with 1 s gaps of near-silence: "talk" with pauses
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000:duration=8', '-af', "volume='if(lt(mod(t,2),1),2,0.001)':eval=frame", talky);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const avatar = (id: string, volumeDb: number, volumeSetByHand?: boolean): Avatar => ({
  id, characterId: 'c', initialPoseId: 'p', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media: 'm', volumeDb, ...(volumeSetByHand ? { volumeSetByHand } : {}) },
  layout: { x: 0, y: 0, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [],
});

describe('auto-level math', () => {
  test('only Talking frames count, energy-averaged', () => {
    const levels = [-30, -30, -10, -10, -30, -100];
    const talking = [1, 1, 0, 0, 1, 1];
    expect(talkingLoudness(levels, talking)).toBeCloseTo(-30, 6);
    expect(autoLevelGain(levels, talking)).toBe(10);
    expect(talkingLoudness([-20, -30], [1, 1])).toBeCloseTo(10 * Math.log10((0.01 + 0.001) / 2), 6);
    expect(autoLevelGain(levels, [0, 0, 0, 0, 0, 0])).toBeNull();
  });

  test('never overwrites a hand-set gain; Re-level replaces it and clears the mark', () => {
    const ep = { ...createEpisode(), avatars: [avatar('a', 0), avatar('b', 3, true)] };
    const auto = applyAutoLevel(ep, { a: 4.5, b: -2 });
    expect(auto.avatars.map(a => a.speaker.volumeDb)).toEqual([4.5, 3]);
    const relevelled = applyAutoLevel(auto, { a: 4.5, b: -2 }, ['b']);
    expect(relevelled.avatars[1].speaker).toEqual({ media: 'm', volumeDb: -2 });
    expect(applyAutoLevel(relevelled, { a: 4.5, b: -2 })).toBe(relevelled);
    expect(relevelSkipped({ a: 4.5, b: null }, ['a', 'b'])).toEqual(['b']);
  });

  test('on a real file the auto-levelled mix measures −20 LUFS over its Talking', async () => {
    for (const file of [talky, ...(existsSync(SPEECH) ? [SPEECH] : [])]) {
      const probeInfo = probe(file);
      const { loudness } = await analyzeAudio(file, Number(probeInfo.format.duration));
      const [talking] = computeTalking([{ levels: loudness.db }], DEFAULT_GATE, loudness.db.length);
      const gain = autoLevelGain(loudness.db, talking)!;
      // measure the gained file on the frames that count (Talking, above the −70 gate) with ffmpeg's own BS.1770 meter
      const kept = join(dir, 'talking-only.wav');
      const keep = [...talking].map((t, f) => t && loudness.db[f] > -70 ? f : -1).filter(f => f >= 0);
      const runs: string[] = [];
      for (let i = 0; i < keep.length; i++) { const start = keep[i]; while (keep[i + 1] === keep[i] + 1) i++; runs.push(`[0:a]atrim=start=${(start / 30).toFixed(6)}:end=${((keep[i] + 1) / 30).toFixed(6)},asetpts=N/SR/TB[r${runs.length}]`); }
      const graph = `${runs.join(';')};${runs.map((_, k) => `[r${k}]`).join('')}concat=n=${runs.length}:v=0:a=1,volume=${gain}dB[out]`;
      ffmpeg('-i', file, '-filter_complex', graph, '-map', '[out]', kept);
      expect(Math.abs(ebur128(kept).integrated - -20)).toBeLessThan(0.5);
    }
  }, 120_000);
});

describe('mix chain', () => {
  test('per-input volume, 48 kHz stereo, amix normalize=0, trimmed to the range', () => {
    const f = mixFilter([{ path: 'a', volumeDb: -3 }, { path: 'b', volumeDb: 2.5 }], { start: 30, end: 120 });
    expect(f).toContain('[0:a:0]asetpts=N/SR/TB,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=-3.00dB[in0]');
    expect(f).toContain('volume=2.50dB[in1]');
    expect(f).toContain('amix=inputs=2:normalize=0');
    expect(f).toContain('atrim=start=1.000000:end=4.000000');
  });

  test('a Range mix of mixed-format inputs is exactly the range, 48 kHz stereo pcm_s24le', async () => {
    const out = join(dir, 'alpha.wav');
    const result = await renderAlphaAudio([{ path: mono, volumeDb: -6 }, { path: stereo, volumeDb: -6 }], { start: 30, end: 150 }, out);
    const info = probe(out);
    expect(info.streams[0]).toMatchObject({ codec_name: 'pcm_s24le', sample_rate: '48000', channels: 2 });
    expect(Number(info.format.duration)).toBeCloseTo(4, 2);
    expect(result.warning).toBeNull();
  });

  test('the Alpha mix warns when it peaks above 0 dBFS', async () => {
    const result = await renderAlphaAudio([{ path: stereo, volumeDb: 24 }], { start: 0, end: 60 }, join(dir, 'hot.wav'));
    expect(result.peakDb).toBeGreaterThan(0);
    expect(result.warning).toMatch(/clip/);
  });

  test('MP4 master lands at −14 ±0.5 LUFS with true peak near −1 dBTP, AAC 192k', async () => {
    for (const [name, inputs] of [['quiet', [{ path: talky, volumeDb: -20 }]], ['hot', [{ path: talky, volumeDb: 12 }, { path: stereo, volumeDb: 6 }]]] as const) {
      const out = join(dir, `${name}.m4a`);
      await renderMasterAudio([...inputs], { start: 0, end: 240 }, out);
      const measured = ebur128(out);
      expect(Math.abs(measured.integrated - -14)).toBeLessThanOrEqual(0.5);
      expect(measured.peak).toBeLessThanOrEqual(-0.5);       // AAC may overshoot the limiter slightly
      const info = probe(out);
      expect(info.streams[0]).toMatchObject({ codec_name: 'aac', sample_rate: '48000', channels: 2 });
      expect(Number(info.format.duration)).toBeCloseTo(8, 1);
    }
  }, 120_000);

  test('a near-silent mix gets a capped master gain and a warning; an empty range is refused', async () => {
    const result = await renderMasterAudio([{ path: talky, volumeDb: -50 }], { start: 0, end: 240 }, join(dir, 'faint.m4a'));
    expect(result.gainDb).toBe(24);
    expect(result.warning).toMatch(/capped/);
    expect(() => mixFilter([], { start: 30, end: 30 })).toThrow(/empty/);
  }, 120_000);

  test('no Speakers: the mix is silence of the range length', async () => {
    const out = join(dir, 'silent.wav');
    await renderAlphaAudio([], { start: 0, end: 45 }, out);
    expect(Number(probe(out).format.duration)).toBeCloseTo(1.5, 2);
    expect((await measureMix([], { start: 0, end: 45 })).integrated).toBe(-Infinity);
  });
});
