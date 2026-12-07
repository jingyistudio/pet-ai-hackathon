/**
 * 定位记录散步：只在本机处理浏览器给的 GPS 点（WGS84），不上传。
 * 过滤精度差和瞬间跳点、算里程、精简存储、算这条轨迹覆盖了团队步道的多少。
 */
import { distanceM } from './playback.js';

/** @typedef {[number, number]} LngLat */
/** @typedef {{ lng: number, lat: number, t: number, acc: number }} Fix */

export const TRACK_RULES = Object.freeze({
  /** 精度（米）比这差的点不要 */
  maxAccuracyM: 40,
  /** 和上一个点距离小于这个（米）当作原地，不记 */
  minStepM: 4,
  /** 速度超过这个（米/秒）当作漂移跳点；人牵狗小跑约 3 米/秒 */
  maxSpeedMps: 6,
  /** 存储时相邻点最小间距（米） */
  keepSpacingM: 5,
  /** 一次散步最多存多少个点 */
  maxPoints: 400,
  /** 判定「走过」团队步道的半径（米） */
  coverRadiusM: 30,
  /** 覆盖率达到多少算走完、能点亮 */
  litCoverage: 0.6,
});

/** @param {Fix} f @returns {LngLat} */
const ll = (f) => [f.lng, f.lat];

/**
 * 判断一个新定位点要不要记。
 * @param {Fix | undefined} last 上一个已记的点
 * @param {Fix} fix
 * @returns {{ accept: boolean, reason: 'ok' | 'inaccurate' | 'still' | 'jump' | 'invalid' }}
 */
export function acceptFix(last, fix, rules = TRACK_RULES) {
  if (!Number.isFinite(fix.lng) || !Number.isFinite(fix.lat) || !Number.isFinite(fix.t) || Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) {
    return { accept: false, reason: 'invalid' };
  }
  if (!Number.isFinite(fix.acc) || fix.acc > rules.maxAccuracyM) return { accept: false, reason: 'inaccurate' };
  if (!last) return { accept: true, reason: 'ok' };
  const d = distanceM(ll(last), ll(fix));
  if (d < rules.minStepM) return { accept: false, reason: 'still' };
  const dt = (fix.t - last.t) / 1000;
  if (dt <= 0 || d / dt > rules.maxSpeedMps) return { accept: false, reason: 'jump' };
  return { accept: true, reason: 'ok' };
}

/**
 * @typedef {{ points: Fix[], pending: Fix[], skipped: number }} TrackState
 */

/** 连续几个彼此吻合、但和锚点对不上的点，就认为锚点是漂移点 */
const REANCHOR_AFTER = 3;

/** @returns {TrackState} */
export function emptyTrack() {
  return { points: [], pending: [], skipped: 0 };
}

/**
 * 记一个新定位点。被当成跳点的点先放进 pending：如果连续 REANCHOR_AFTER 个彼此吻合，
 * 说明是上一个记下的点漂了（常见于刚开定位的第一下）。刚开始记录（不超过 3 个点）时换掉锚点，
 * 中途则接受新位置，避免轨迹被一个坏点一直锁住。
 * @param {TrackState} state
 * @param {Fix} fix
 * @returns {TrackState}
 */
export function pushFix(state, fix, rules = TRACK_RULES) {
  const verdict = acceptFix(state.points[state.points.length - 1], fix, rules);
  if (verdict.accept) return { points: [...state.points, fix], pending: [], skipped: state.skipped };
  if (verdict.reason !== 'jump') {
    return { ...state, skipped: state.skipped + (verdict.reason === 'still' ? 0 : 1) };
  }
  const last = state.pending[state.pending.length - 1];
  const fits = !last || acceptFix(last, fix, rules).accept;
  const pending = fits ? [...state.pending, fix] : [fix];
  if (pending.length < REANCHOR_AFTER) return { points: state.points, pending, skipped: state.skipped + 1 };
  const points = state.points.length <= 3 ? pending : [...state.points, ...pending];
  return { points, pending: [], skipped: state.skipped };
}

/** @param {ReadonlyArray<LngLat>} path 折线总长（米） */
export function pathLength(path) {
  let m = 0;
  for (let i = 1; i < path.length; i++) m += distanceM(path[i - 1], path[i]);
  return m;
}

/**
 * 存之前精简：相邻点至少隔 keepSpacingM 米，总数不超过 maxPoints（均匀抽取，首尾保留）。
 * @param {ReadonlyArray<LngLat>} path
 * @returns {LngLat[]}
 */
export function simplifyTrack(path, rules = TRACK_RULES) {
  if (path.length <= 2) return path.map((p) => [p[0], p[1]]);
  /** @type {LngLat[]} */
  const spaced = [[path[0][0], path[0][1]]];
  for (let i = 1; i < path.length - 1; i++) {
    if (distanceM(spaced[spaced.length - 1], path[i]) >= rules.keepSpacingM) spaced.push([path[i][0], path[i][1]]);
  }
  const lastPoint = path[path.length - 1];
  spaced.push([lastPoint[0], lastPoint[1]]);
  if (spaced.length <= rules.maxPoints) return spaced;
  const step = (spaced.length - 1) / (rules.maxPoints - 1);
  return Array.from({ length: rules.maxPoints }, (_, i) => spaced[Math.round(i * step)]);
}

/** 以 origin 为原点的局部平面坐标（米），几百米范围内误差很小。 */
function planar(/** @type {LngLat} */ origin) {
  const k = Math.cos((origin[1] * Math.PI) / 180) * 111320;
  return (/** @type {LngLat} */ p) => [(p[0] - origin[0]) * k, (p[1] - origin[1]) * 110540];
}

/** 点到线段的距离（平面米） */
function toSegment(/** @type {number[]} */ p, /** @type {number[]} */ a, /** @type {number[]} */ b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * 实走轨迹覆盖了团队步道的多少：沿步道每 10 米取一个点，看离轨迹是否在 radius 米以内。
 * 两者都是 WGS84，不用换算。
 * @param {ReadonlyArray<LngLat>} track
 * @param {ReadonlyArray<LngLat>} route
 * @returns {number} 0–1
 */
export function routeCoverage(track, route, rules = TRACK_RULES) {
  if (track.length < 2 || route.length < 2) return 0;
  const to = planar(route[0]);
  const t = track.map(to);
  /** @type {number[][]} */
  const samples = [];
  for (let i = 1; i < route.length; i++) {
    const a = to(route[i - 1]);
    const b = to(route[i]);
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10));
    for (let k = 0; k < n; k++) samples.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  samples.push(to(route[route.length - 1]));
  let hit = 0;
  for (const s of samples) {
    for (let i = 1; i < t.length; i++) {
      if (toSegment(s, t[i - 1], t[i]) <= rules.coverRadiusM) { hit += 1; break; }
    }
  }
  return hit / samples.length;
}
