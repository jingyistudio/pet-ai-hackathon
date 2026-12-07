import { describe, expect, it } from 'vitest';
import { fogCorridorPx, sampleSpots } from './map-fog';

describe('走到才亮的雾层', () => {
  it('清晰带宽度随比例尺变化，并限制在 36–160 像素', () => {
    expect(fogCorridorPx(1)).toBe(110);
    expect(fogCorridorPx(0.2)).toBe(160);
    expect(fogCorridorPx(10)).toBe(36);
    expect(fogCorridorPx(Number.NaN)).toBe(72);
  });

  it('示例贴纸放在路线外接框之外，一个东北、一个西南', () => {
    const path: [number, number][] = [[120.024, 30.36], [120.03, 30.364]];
    const [cup, chest] = sampleSpots(path);
    expect(cup.kind).toBe('cup');
    expect(cup.at[0]).toBeGreaterThan(120.03);
    expect(chest.at[0]).toBeLessThan(120.024);
    expect(cup.label).toContain('示例');
    expect(sampleSpots([[120, 30]])).toEqual([]);
  });
});
