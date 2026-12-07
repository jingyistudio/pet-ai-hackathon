/**
 * 「走到才亮」雾层的几何：清晰带的像素宽度、示例贴纸放在路线外的雾里。坐标都是高德的 GCJ-02。
 */
import type { LngLat } from './types';

/** 清晰带半宽约 55 米，按当前比例尺（米/像素）换成像素，限制在 36–160 像素 */
export function fogCorridorPx(metersPerPixel: number, radiusM = 55): number {
  if (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0) return 72;
  return Math.max(36, Math.min(160, (2 * radiusM) / metersPerPixel));
}

export interface SampleSpot {
  kind: 'cup' | 'chest';
  label: string;
  at: LngLat;
}

/**
 * 两张示例贴纸：咖啡杯在路线东北外侧（雾里 · 示例），宝箱在西南外侧（走到才亮 · 示例）。
 * 只是设计图里的示意，不对应真实店铺或奖励。
 */
export function sampleSpots(path: ReadonlyArray<LngLat>): SampleSpot[] {
  if (path.length < 2) return [];
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lng, lat] of path) { w = Math.min(w, lng); e = Math.max(e, lng); s = Math.min(s, lat); n = Math.max(n, lat); }
  const dx = Math.max(e - w, 0.002);
  const dy = Math.max(n - s, 0.0015);
  return [
    { kind: 'cup', label: '雾里 · 示例', at: [e + dx * 0.18, n - dy * 0.25] },
    { kind: 'chest', label: '走到才亮 · 示例', at: [w - dx * 0.12, s + dy * 0.2] },
  ];
}
