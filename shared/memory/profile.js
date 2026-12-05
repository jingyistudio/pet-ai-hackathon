/**
 * 小号档案：字段名和取值以 docs/小号档案字段.md 为准，一个字不改。
 *
 * @typedef {import('../quiz/personality.js').MbtiType} MbtiType
 * @typedef {import('../quiz/scene.js').SocialBattery} SocialBattery
 * @typedef {import('../quiz/scene.js').AvoidTag} AvoidTag
 * @typedef {{
 *   name: string,
 *   size: 'small' | 'medium' | 'large',
 *   age_stage: 'puppy' | 'adult' | 'senior',
 *   energy: 'high' | 'mid' | 'low',
 *   social_battery: SocialBattery,
 *   avoid_tags: AvoidTag[],
 *   mbti_type: MbtiType,
 *   voice: string,
 * }} Profile
 */
import { MBTI_TYPES } from '../quiz/personality.js';

export const PROFILE_ENUMS = Object.freeze({
  size: Object.freeze(['small', 'medium', 'large']),
  age_stage: Object.freeze(['puppy', 'adult', 'senior']),
  energy: Object.freeze(['high', 'mid', 'low']),
  social_battery: Object.freeze(['high', 'mid', 'low']),
  avoid_tags: Object.freeze(['large_dogs', 'strangers', 'crowds']),
  mbti_type: MBTI_TYPES,
});

const NAME_MAX = 12;
const VOICE_MAX = 40;

/** @type {Record<SocialBattery, string>} */
const DEFAULT_VOICES = {
  low: '我闻东西慢，你别催我哦。',
  mid: '我喜欢走走停停，碰到合眼缘的再打招呼。',
  high: '外面的朋友我都想认识，带我去热闹点的地方吧！',
};

/**
 * 小号一句话的默认值：按社交电量给，用户可以自己改。
 * @param {SocialBattery} socialBattery
 * @returns {string}
 */
export function defaultVoice(socialBattery) {
  return DEFAULT_VOICES[socialBattery] ?? DEFAULT_VOICES.mid;
}

/**
 * @param {unknown} value
 * @param {ReadonlyArray<string>} allowed
 */
function oneOf(value, allowed) {
  return typeof value === 'string' && allowed.includes(value);
}

/**
 * 校验并整理档案（去空格、标签去重排序）。不合法时 errors 里写清是哪个字段。
 * @param {unknown} input
 * @returns {{ ok: true, profile: Profile } | { ok: false, errors: string[] }}
 */
export function validateProfile(input) {
  const p = /** @type {Record<string, unknown>} */ (input && typeof input === 'object' ? input : {});
  const errors = [];
  const name = typeof p.name === 'string' ? p.name.trim() : '';
  if (!name || name.length > NAME_MAX) errors.push(`name：名字 1–${NAME_MAX} 个字`);
  for (const key of /** @type {const} */ (['size', 'age_stage', 'energy', 'social_battery', 'mbti_type'])) {
    if (!oneOf(p[key], PROFILE_ENUMS[key])) errors.push(`${key}：取值不在 ${PROFILE_ENUMS[key].join(' / ')} 里`);
  }
  const tags = Array.isArray(p.avoid_tags) ? p.avoid_tags : null;
  if (!tags || !tags.every((t) => oneOf(t, PROFILE_ENUMS.avoid_tags))) {
    errors.push(`avoid_tags：只能是 ${PROFILE_ENUMS.avoid_tags.join(' / ')} 组成的数组`);
  }
  const voice = typeof p.voice === 'string' ? p.voice.trim() : '';
  if (!voice || voice.length > VOICE_MAX) errors.push(`voice：小号一句话 1–${VOICE_MAX} 个字`);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    profile: /** @type {Profile} */ ({
      name,
      size: p.size,
      age_stage: p.age_stage,
      energy: p.energy,
      social_battery: p.social_battery,
      avoid_tags: PROFILE_ENUMS.avoid_tags.filter((t) => /** @type {unknown[]} */ (tags).includes(t)),
      mbti_type: p.mbti_type,
      voice,
    }),
  };
}
