/**
 * 四种路线风格（12-07 「性格配路线」海报）：草坪交流线、开阔探索线、安静嗅闻线、平路短慢线。
 * 海报按 MBTI 举例，但团队规定 MBTI 只是次要参考，这里按避雷标签、社交电量、精力、年龄段估算（docs/23）。
 */
import type { Profile } from '../../../shared/memory/profile.js';

export interface RouteStyle {
  name: string;
  color: string;
  why: string;
}

const LAWN: RouteStyle = { name: '草坪交流线', color: '#F5D38B', why: '社交电量高、没有避雷，可以去有小伙伴的草坪（docs/23 第 1 条）' };
const OPEN: RouteStyle = { name: '开阔探索线', color: '#F9946D', why: '精力足，走长一点、路宽的地方（docs/23 第 3 条）' };
const SNIFF: RouteStyle = { name: '安静嗅闻线', color: '#97CAF3', why: '社交电量低或怕生，走人少的支路，留时间闻（docs/23 第 4、7 条）' };
const FLAT: RouteStyle = { name: '平路短慢线', color: '#A3DEC5', why: '幼犬或老年犬，走平路短线、少台阶（docs/23 第 10、11 条）' };

export function routeStyle(p: Pick<Profile, 'age_stage' | 'social_battery' | 'avoid_tags' | 'energy'>): RouteStyle {
  if (p.age_stage === 'puppy' || p.age_stage === 'senior') return FLAT;
  if (p.social_battery === 'low' || p.avoid_tags.includes('strangers')) return SNIFF;
  if (p.social_battery === 'high' && p.avoid_tags.length === 0) return LAWN;
  if (p.energy === 'high') return OPEN;
  return p.energy === 'low' ? FLAT : SNIFF;
}

/** 首页路线卡第二行：这只狗要避开什么、几点能出门 */
export function constraintLine(p: Pick<Profile, 'avoid_tags'>, beforeSeven: boolean): string {
  const parts: string[] = [];
  if (p.avoid_tags.includes('large_dogs')) parts.push('避开大型犬聚集的草坪');
  if (p.avoid_tags.includes('crowds')) parts.push('避开人多的商圈');
  if (p.avoid_tags.includes('strangers')) parts.push('避开迎面要让行的窄巷');
  parts.push(beforeSeven ? '出发前核对当地限养时段' : '准入以场地告示为准');
  return [parts[0], parts[parts.length - 1]].filter((v, i, a) => a.indexOf(v) === i).join(' · ');
}
