import { describe, expect, it } from 'vitest';
import { distanceM } from '../../../shared/walk/playback.js';
import { sharedOutline } from './geography';
import type { LngLat } from './types';

describe('分享轮廓', () => {
  it('依据坐标长度从两端各去掉 200 米', () => {
    const path: LngLat[] = [[120, 30], [120.004, 30], [120.008, 30]];
    const outline = sharedOutline(path, 200);
    expect(distanceM(path[0], outline[0])).toBeCloseTo(200, 1);
    expect(distanceM(path.at(-1)!, outline.at(-1)!)).toBeCloseTo(200, 1);
  });
  it('删除不足 400 米的整段，不泄露起终点', () => {
    expect(sharedOutline([[120, 30], [120.002, 30]], 200)).toEqual([]);
  });
});
