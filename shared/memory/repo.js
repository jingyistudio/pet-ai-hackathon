/**
 * 宠物记忆仓库（工单 05）：档案、遛狗记录、偏好、设置，全部存在浏览器本地。
 * 只走平台适配层的存储接口（platform.storage），不直接碰 localStorage；比赛后只换存储实现。
 *
 * @typedef {import('./profile.js').Profile} Profile
 * @typedef {import('../platform/index.js').Storage} Storage
 * @typedef {'good' | 'bad' | null} Rating
 * @typedef {{
 *   id: string,
 *   route_id: string,
 *   route_name: string,
 *   geometry_version?: string,
 *   started_at: string,
 *   duration_min: number,
 *   distance_m: number,
 *   rating: Rating,
 *   note?: string,
 *   simulated?: boolean,
 * }} Walk
 * @typedef {{ usual_time_slot: string | null, liked_route_ids: string[], avoid_route_ids: string[] }} Preferences
 * @typedef {{ same_route_enabled: boolean }} Settings  same_route_enabled：同路提醒，默认关闭，单独同意才开。
 */
import { validateProfile } from './profile.js';
import { hourOf, toBeijingIso } from './time.js';

export const STORAGE_KEYS = Object.freeze({
  profile: 'walk_agent.profile',
  walks: 'walk_agent.walks',
  settings: 'walk_agent.settings',
});

/** 请求里带最近 20 条（docs/API.md 第一节第 4 条）。 */
export const RECENT_LIMIT = 20;
/** 本地最多留这么多条，防止无限增长。 */
const KEEP_LIMIT = 200;
const NOTE_MAX = 40;

/** @type {Settings} */
const DEFAULT_SETTINGS = Object.freeze({ same_route_enabled: false });

/**
 * @param {unknown} w
 * @returns {w is Walk}
 */
export function isWalk(w) {
  const x = /** @type {Record<string, unknown>} */ (w);
  return (
    !!x &&
    typeof x === 'object' &&
    typeof x.id === 'string' &&
    x.id.startsWith('walk_') &&
    typeof x.route_id === 'string' &&
    typeof x.route_name === 'string' &&
    typeof x.started_at === 'string' &&
    Number.isFinite(x.duration_min) &&
    Number.isFinite(x.distance_m) &&
    (x.rating === 'good' || x.rating === 'bad' || x.rating === null)
  );
}

/**
 * 偏好：常走时段取出现最多的整点；评好、评不好按每条路线「最近一次评分」算，顺序按第一次出现。
 * @param {ReadonlyArray<Walk>} walks
 * @returns {Preferences}
 */
export function computePreferences(walks) {
  const chrono = [...walks].sort((a, b) => a.started_at.localeCompare(b.started_at));
  /** @type {Map<number, number>} */
  const hours = new Map();
  /** @type {Map<string, 'good' | 'bad'>} */
  const latest = new Map();
  for (const w of chrono) {
    const h = hourOf(w.started_at);
    if (h !== null) hours.set(h, (hours.get(h) ?? 0) + 1);
    if (w.rating) latest.set(w.route_id, w.rating);
  }
  let best = null;
  for (const [h, n] of hours) {
    if (best === null || n > /** @type {number} */ (hours.get(best))) best = h;
  }
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const ids = [...latest.keys()];
  return {
    usual_time_slot: best === null ? null : `${pad(best)}:00-${pad((best + 1) % 24)}:00`,
    liked_route_ids: ids.filter((id) => latest.get(id) === 'good'),
    avoid_route_ids: ids.filter((id) => latest.get(id) === 'bad'),
  };
}

/**
 * @param {Storage} storage
 * @param {{ now?: () => Date, random?: () => number }} [deps]
 */
export function createMemoryRepo(storage, { now = () => new Date(), random = Math.random } = {}) {
  /** @returns {Walk[]} */
  function readWalks() {
    const raw = storage.get(STORAGE_KEYS.walks);
    return Array.isArray(raw) ? raw.filter(isWalk) : [];
  }

  /** @param {Walk[]} walks */
  function writeWalks(walks) {
    const kept = [...walks].sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, KEEP_LIMIT);
    storage.set(STORAGE_KEYS.walks, kept);
    return kept;
  }

  /**
   * 时间戳＋随机两位；撞了就在后面加序号（时钟和随机数都固定时也不会死循环）。
   * @param {ReadonlyArray<Walk>} existing
   */
  function newWalkId(existing) {
    const taken = new Set(existing.map((w) => w.id));
    const base = `walk_${now().getTime().toString(36)}${Math.floor(random() * 1296).toString(36).padStart(2, '0')}`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
    return id;
  }

  /**
   * @param {unknown} input
   * @returns {Profile}
   */
  function saveProfile(input) {
    const result = validateProfile(input);
    if (!result.ok) throw new TypeError(`档案不合法：${result.errors.join('；')}`);
    storage.set(STORAGE_KEYS.profile, result.profile);
    return result.profile;
  }

  /** @returns {Settings} */
  function getSettings() {
    const raw = /** @type {Partial<Settings> | null} */ (storage.get(STORAGE_KEYS.settings));
    return { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? { same_route_enabled: raw.same_route_enabled === true } : {}) };
  }

  return {
    /** @returns {Profile | null} 存的内容不合法时按「没有档案」处理。 */
    getProfile() {
      const result = validateProfile(storage.get(STORAGE_KEYS.profile));
      return result.ok ? result.profile : null;
    },

    saveProfile,

    /**
     * @param {{ limit?: number }} [options]
     * @returns {Walk[]} 新的在前
     */
    listWalks({ limit = RECENT_LIMIT } = {}) {
      return readWalks()
        .sort((a, b) => b.started_at.localeCompare(a.started_at))
        .slice(0, limit);
    },

    /**
     * @param {string} id
     * @returns {Walk | null}
     */
    getWalk(id) {
      return readWalks().find((w) => w.id === id) ?? null;
    },

    /**
     * 存一次遛狗。没给 id 和 started_at 时自动生成；rating 默认 null（还没评）。
     * @param {Omit<Walk, 'id' | 'started_at' | 'rating'> & Partial<Pick<Walk, 'id' | 'started_at' | 'rating'>>} input
     * @returns {Walk}
     */
    saveWalk(input) {
      const walks = readWalks();
      const walk = {
        ...input,
        id: input.id ?? newWalkId(walks),
        started_at: input.started_at ?? toBeijingIso(now()),
        rating: input.rating ?? null,
      };
      if (!isWalk(walk)) throw new TypeError('遛狗记录缺字段或取值不对');
      writeWalks([...walks.filter((w) => w.id !== walk.id), walk]);
      return walk;
    },

    /**
     * @param {string} id
     * @param {'good' | 'bad'} rating
     * @param {string} [note] 主人的一句话，可选
     * @returns {Walk}
     */
    rateWalk(id, rating, note) {
      if (rating !== 'good' && rating !== 'bad') throw new TypeError(`评分只能是 good 或 bad：${rating}`);
      const walks = readWalks();
      const found = walks.find((w) => w.id === id);
      if (!found) throw new RangeError(`没有这条遛狗记录：${id}`);
      const trimmed = typeof note === 'string' ? note.trim().slice(0, NOTE_MAX) : '';
      const { note: _old, ...rest } = found;
      /** @type {Walk} */
      const updated = trimmed ? { ...rest, rating, note: trimmed } : { ...rest, rating };
      writeWalks(walks.map((w) => (w.id === id ? updated : w)));
      return updated;
    },

    /** @returns {Preferences} */
    preferences() {
      return computePreferences(readWalks());
    },

    getSettings,

    /**
     * @param {Partial<Settings>} patch
     * @returns {Settings}
     */
    saveSettings(patch) {
      const next = { ...getSettings(), same_route_enabled: patch.same_route_enabled === true };
      storage.set(STORAGE_KEYS.settings, next);
      return next;
    },

    /**
     * 载入演示数据（mock/demo-memory.json）：覆盖档案和记录，历史记录一律标「模拟」。
     * @param {{ profile: unknown, walks: unknown }} demo
     * @returns {{ profile: Profile, walks: Walk[] }}
     */
    loadDemo(demo) {
      const profile = saveProfile(demo?.profile);
      const walks = (Array.isArray(demo?.walks) ? demo.walks : []).map((w) => ({ ...w, simulated: true })).filter(isWalk);
      return { profile, walks: writeWalks(walks) };
    },

    /** 清空本机的档案、记录和设置。 */
    clear() {
      for (const key of Object.values(STORAGE_KEYS)) storage.remove(key);
    },
  };
}

/** @typedef {ReturnType<typeof createMemoryRepo>} MemoryRepo */
