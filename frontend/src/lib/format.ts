/** 页面上的中文显示：枚举值、距离、时长、日期。 */
import type { WalkDistance } from './types';

export const SIZE_TEXT = { small: '小型', medium: '中型', large: '大型' } as const;
export const AGE_TEXT = { puppy: '幼犬', adult: '成年', senior: '老年' } as const;
export const LEVEL_TEXT = { high: '高', mid: '中', low: '低' } as const;
export const AVOID_TEXT = { large_dogs: '大型犬', strangers: '陌生犬', crowds: '多狗聚集' } as const;

export const DISTANCE_OPTIONS: ReadonlyArray<{ value: WalkDistance; label: string; hint: string }> = [
  { value: 'short', label: '近一点', hint: '1.5 公里内' },
  { value: 'mid', label: '中等', hint: '1.5–3 公里' },
  { value: 'long', label: '远一点', hint: '3 公里以上' },
];

export function avoidText(tags: ReadonlyArray<string>): string {
  const names = tags.map((t) => AVOID_TEXT[t as keyof typeof AVOID_TEXT]).filter(Boolean);
  return names.length ? names.join('、') : '没有特别要避开的';
}

/** 1250 → 「1.25 公里」，800 → 「800 米」 */
export function formatDistance(m: number): string {
  if (!Number.isFinite(m) || m < 0) return '—';
  if (m < 1000) return `${Math.round(m)} 米`;
  const km = Math.round(m / 10) / 100;
  return `${km} 公里`;
}

export function formatMinutes(min: number): string {
  if (!Number.isFinite(min) || min < 0) return '—';
  return `${Math.round(min)} 分钟`;
}

/** 「2026-12-05T19:08:00+08:00」→「12-05 19:08」，按字符串自己写的时区，不换算。 */
export function formatWalkTime(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  return m ? `${m[1]}-${m[2]} ${m[3]}:${m[4]}` : iso;
}

/**
 * 分享卡只写粗时间（TASKS 12-05 深夜：时间只写「周末早上」这种），不写日期和几点。
 * 按字符串自己的时区算星期几和时段。
 */
export function coarseTime(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):/.exec(iso);
  if (!m) return '某天';
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  const hour = Number(m[4]);
  const part = hour < 5 ? '深夜' : hour < 11 ? '早上' : hour < 14 ? '中午' : hour < 18 ? '下午' : '晚上';
  return `${day === 0 || day === 6 ? '周末' : '工作日'}${part}`;
}
