/**
 * 地图点亮：在这台设备上走过（含模拟遛狗）的路线算「已点亮」。
 * 示例小号自带的演示历史（walk_001 这种编号）只用来算偏好，不点亮地图，这样演示时能看到地图一点点亮起来。
 * 探索比例 = 已点亮路线的长度之和 ÷ 四条示意路线的总长，只是示意，不是真实街区覆盖率。
 */
import type { RouteDetail } from './types';
import { TRACK_RULES } from '../../../shared/walk/track.js';

/** docs/API.md 第四节的四条示意路线 */
export const ROUTE_IDS = ['route_bailu', 'route_yuniaoji', 'route_yizhi_outer', 'route_yuhu_shore'] as const;

export interface WalkLike {
  id: string;
  route_id: string;
  started_at?: string;
  geometry_version?: string;
  /** 'gps'：定位记录的实走；没有就是模拟回放 */
  source?: string;
  /** 实走轨迹覆盖这条团队步道的比例 0–1 */
  coverage?: number;
}

const DEMO_SEED = /^walk_\d{3}$/;

export const isDemoSeed = (walkId: string): boolean => DEMO_SEED.test(walkId);

const isLandmark = (name: string) => !/出发|起点|终点|入口|家/.test(name);

export interface LitState {
  litIds: Set<string>;
  exploredPct: number;
  unlocked: string[];
}

/** 这次记录用的是不是当前这版路线几何（战报能不能画、能不能分享看它） */
export function sameGeometry(walk: WalkLike, route: RouteDetail) {
  if (walk.route_id !== route.id) return false;
  return route.path_source === 'sketch' ? !walk.geometry_version :
    !!route.geometry_version && walk.geometry_version === route.geometry_version;
}

/** 能不能点亮这段：版本一致；实走还要沿团队步道走够一定比例（shared/walk/track.js 的 litCoverage） */
export function usesWalkGeometry(walk: WalkLike, route: RouteDetail) {
  if (!sameGeometry(walk, route)) return false;
  return walk.source !== 'gps' || (walk.coverage ?? 0) >= TRACK_RULES.litCoverage;
}

export function litState(walks: ReadonlyArray<WalkLike>, routes: ReadonlyArray<RouteDetail>): LitState {
  const completed = walks.filter(w => !isDemoSeed(w.id));
  const playable = routes.filter(route => route.recommendation_eligible !== false);
  const lit = playable.filter(route => completed.some(walk => usesWalkGeometry(walk, route)));
  const litIds = new Set(lit.map(route => route.id));
  const total = playable.reduce((n, route) => n + route.distance_m, 0);
  const exploredPct = total ? Math.round((lit.reduce((n, r) => n + r.distance_m, 0) / total) * 100) : 0;
  const unlocked = lit.flatMap((r) => r.waypoints.map((w) => w.name).filter(isLandmark));
  return { litIds, exploredPct, unlocked };
}

export interface WalkGain {
  isNewRoute: boolean;
  gainPct: number;
  newlyUnlocked: string[];
  exploredPct: number;
}

/** 这次遛狗给地图添了什么：和它之前的记录比。 */
export function walkGain(walks: ReadonlyArray<WalkLike>, walkId: string, routes: ReadonlyArray<RouteDetail>): WalkGain {
  const before = litState(walks.filter((w) => w.id !== walkId), routes);
  const after = litState(walks, routes);
  return {
    isNewRoute: after.litIds.size > before.litIds.size,
    gainPct: after.exploredPct - before.exploredPct,
    newlyUnlocked: after.unlocked.filter((n) => !before.unlocked.includes(n)),
    exploredPct: after.exploredPct,
  };
}
