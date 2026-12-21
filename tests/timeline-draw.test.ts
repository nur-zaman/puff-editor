import { describe, expect, it } from 'vitest';
import { maxColumns, peakColumns, pickPeakLevel, runs } from '../src/timeline/draw';

const levels = [100, 20, 4, 1].map(perSecond => ({ perSecond, minMax: [] as number[] }));
describe('timeline drawing', () => {
  it('picks the coarsest peaks level with a bucket per pixel', () => {
    expect(pickPeakLevel(levels, 0.01)!.perSecond).toBe(1);    // 0.3 px/s
    expect(pickPeakLevel(levels, 0.1)!.perSecond).toBe(4);     // 3 px/s
    expect(pickPeakLevel(levels, 1)!.perSecond).toBe(100);     // 30 px/s
    expect(pickPeakLevel(levels, 20)!.perSecond).toBe(100);    // finer than any level
    expect(pickPeakLevel([], 1)).toBeNull();
  });
  it('aggregates peaks into pixel columns, NaN past the audio', () => {
    // 1 bucket per second = 30 frames: buckets (−10,10), (−127,127), (0,64)
    const level = { perSecond: 1, minMax: [-10, 10, -127, 127, 0, 64] };
    const cols = peakColumns(level, { start: 0, pxPerFrame: 1 / 30, width: 5 }, 5);   // a second per column
    expect(Array.from(cols.slice(0, 6)).map(v => +v.toFixed(3))).toEqual([-0.079, 0.079, -1, 1, 0, 0.504]);
    expect(Number.isNaN(cols[6])).toBe(true);
    // two seconds per column take the extremes of both buckets
    const wide = peakColumns(level, { start: 0, pxPerFrame: 1 / 60, width: 2 }, 2);
    expect(Array.from(wide.slice(0, 2))).toEqual([-1, 1]);
  });
  it('takes the max of a per-frame track per column', () => {
    const v = Float32Array.from([0, 0.5, 0.2, 1, 0, 0]);
    expect(Array.from(maxColumns(v, { start: 0, pxPerFrame: 0.5, width: 4 }, 4)).map(n => Number.isNaN(n) ? 'nan' : +n.toFixed(2))).toEqual([0.5, 1, 0, 'nan']);
    expect(Array.from(maxColumns(v, { start: 2, pxPerFrame: 2, width: 4 }, 4)).map(n => +n.toFixed(2))).toEqual([0.2, 0.2, 1, 1]);
  });
  it('finds runs of a flag track', () => {
    expect(runs(Uint8Array.from([0, 1, 1, 0, 1]))).toEqual([[1, 3], [4, 5]]);
    expect(runs(Uint8Array.from([]))).toEqual([]);
  });
});
