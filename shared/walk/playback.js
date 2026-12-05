/**
 * 模拟遛狗的播放逻辑（纯函数，页面只管画）：沿路线按米数前进，走到 trigger_at_m 停下弹卡，
 * 卡片停留 holdMs 后继续走；点卡片暂停，再点继续。
 *
 * @typedef {[lng: number, lat: number]} LngLat
 * @typedef {{ id: string, trigger_at_m: number }} TriggerCard
 * @typedef {{
 *   distanceM: number,
 *   durationMs: number,
 *   holdMs: number,
 *   triggers: ReadonlyArray<{ id: string, at: number }>,
 *   meters: number,
 *   activeCardId: string | null,
 *   holdLeftMs: number,
 *   shownIds: string[],
 *   paused: boolean,
 *   done: boolean,
 * }} PlaybackState
 */

const EARTH_RADIUS_M = 6371008.8;

/**
 * @param {LngLat} a
 * @param {LngLat} b
 * @returns {number} 两点间大圆距离（米）
 */
export function distanceM(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * 沿折线走到 fraction（0–1）处的坐标。路线的 distance_m 和手画坐标的几何长度不一定相等，
 * 所以按比例走，不按米数直接量。
 * @param {ReadonlyArray<LngLat>} path
 * @param {number} fraction
 * @returns {LngLat}
 */
export function pointAtFraction(path, fraction) {
  if (path.length === 0) throw new RangeError('路线没有坐标点');
  if (path.length === 1) return [path[0][0], path[0][1]];
  const f = Math.min(1, Math.max(0, fraction));
  const segs = path.slice(1).map((p, i) => distanceM(path[i], p));
  const total = segs.reduce((s, d) => s + d, 0);
  if (total === 0) return [path[0][0], path[0][1]];
  let left = f * total;
  for (let i = 0; i < segs.length; i++) {
    if (left <= segs[i] || i === segs.length - 1) {
      const t = segs[i] === 0 ? 0 : Math.min(1, left / segs[i]);
      const [a, b] = [path[i], path[i + 1]];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    left -= segs[i];
  }
  return [path[path.length - 1][0], path[path.length - 1][1]];
}

/**
 * 已经走过的那段折线（起点到 fraction 处），给地图画实线用。
 * @param {ReadonlyArray<LngLat>} path
 * @param {number} fraction
 * @returns {LngLat[]}
 */
export function pathUntil(path, fraction) {
  if (path.length < 2) return path.map((p) => [p[0], p[1]]);
  const f = Math.min(1, Math.max(0, fraction));
  const segs = path.slice(1).map((p, i) => distanceM(path[i], p));
  const total = segs.reduce((s, d) => s + d, 0);
  /** @type {LngLat[]} */
  const out = [[path[0][0], path[0][1]]];
  let left = f * total;
  for (let i = 0; i < segs.length && left > 0; i++) {
    if (left >= segs[i]) {
      out.push([path[i + 1][0], path[i + 1][1]]);
      left -= segs[i];
    } else {
      const t = left / segs[i];
      out.push([path[i][0] + (path[i + 1][0] - path[i][0]) * t, path[i][1] + (path[i + 1][1] - path[i][1]) * t]);
      left = 0;
    }
  }
  return out;
}

/**
 * 分享路线卡用：起点、终点各裁掉 trimM 米，只留中间一段，别人看不出从哪栋楼出发。
 * 路线太短（裁完不剩）时返回空数组，页面就不画路线。
 * @param {ReadonlyArray<LngLat>} path
 * @param {number} totalM 路线长度（distance_m）
 * @param {number} trimM
 * @returns {LngLat[]}
 */
export function trimEnds(path, totalM, trimM) {
  if (path.length < 2 || !(totalM > trimM * 2)) return [];
  const from = trimM / totalM;
  const to = 1 - from;
  const head = pathUntil(path, to);
  const reversed = [...head].reverse();
  const cut = pathUntil(reversed, 1 - from / to);
  return cut.reverse();
}

/**
 * @param {{ distanceM: number, cards: ReadonlyArray<TriggerCard>, durationMs?: number, holdMs?: number }} options
 * @returns {PlaybackState}
 */
export function createPlayback({ distanceM: total, cards, durationMs = 60000, holdMs = 4000 }) {
  if (!(total > 0)) throw new RangeError(`路线长度要大于 0：${total}`);
  const triggers = [...cards]
    .map((c) => ({ id: c.id, at: Math.min(total, Math.max(0, Number(c.trigger_at_m) || 0)) }))
    .sort((a, b) => a.at - b.at);
  return { distanceM: total, durationMs, holdMs, triggers, meters: 0, activeCardId: null, holdLeftMs: 0, shownIds: [], paused: false, done: false };
}

/**
 * 推进 dtMs 毫秒。一次最多弹一张卡：走到卡的位置就停在那里，剩下的时间作废。
 * @param {PlaybackState} state
 * @param {number} dtMs
 * @returns {PlaybackState}
 */
export function tick(state, dtMs) {
  if (state.done || state.paused || !(dtMs > 0)) return state;
  if (state.holdLeftMs > 0) {
    const holdLeftMs = state.holdLeftMs - dtMs;
    return holdLeftMs > 0 ? { ...state, holdLeftMs } : { ...state, holdLeftMs: 0, activeCardId: null, done: isFinished(state, state.meters) };
  }
  const target = Math.min(state.distanceM, state.meters + (dtMs * state.distanceM) / state.durationMs);
  const next = state.triggers.find((t) => !state.shownIds.includes(t.id) && t.at <= target);
  if (next) {
    return { ...state, meters: Math.max(state.meters, next.at), activeCardId: next.id, holdLeftMs: state.holdMs, shownIds: [...state.shownIds, next.id] };
  }
  return { ...state, meters: target, done: isFinished(state, target) };
}

/**
 * @param {PlaybackState} state
 * @param {number} meters
 */
function isFinished(state, meters) {
  return meters >= state.distanceM && state.triggers.every((t) => state.shownIds.includes(t.id));
}

/**
 * @param {PlaybackState} state
 * @returns {PlaybackState}
 */
export function togglePause(state) {
  return state.done ? state : { ...state, paused: !state.paused };
}

/**
 * 当前卡片立刻收起，接着走。
 * @param {PlaybackState} state
 * @returns {PlaybackState}
 */
export function dismissCard(state) {
  if (!state.activeCardId) return state;
  return { ...state, activeCardId: null, holdLeftMs: 0, paused: false, done: isFinished(state, state.meters) };
}

/**
 * @param {PlaybackState} state
 * @returns {number} 0–1
 */
export function progressOf(state) {
  return state.meters / state.distanceM;
}
