/**
 * 3 道遛狗场景题（docs/16）：只算社交电量和避雷标签，不改 8 型算法。
 * 结果是估算值，不是行为学诊断，页面要写「仅供参考」。
 *
 * @typedef {'A' | 'B' | 'C'} SceneChoice
 * @typedef {'high' | 'mid' | 'low'} SocialBattery
 * @typedef {'large_dogs' | 'strangers' | 'crowds'} AvoidTag
 */

/**
 * social：Q8、Q9 的社交分；avoid：选了这项带上的避雷标签。Q10 只决定电量走向，不计社交分。
 * @type {ReadonlyArray<{ id: string, q: string, opts: ReadonlyArray<{ key: SceneChoice, text: string, social?: number, avoid?: AvoidTag[] }> }>}
 */
export const SCENE_QUESTIONS = Object.freeze([
  {
    id: 'q8',
    q: '草坪上突然冲来一只大金毛，你家狗会？',
    opts: [
      { key: 'A', text: '冲上去贴贴，尾巴摇成风车', social: 2 },
      { key: 'B', text: '躲到你腿后面，暗中观察', social: 1, avoid: ['large_dogs'] },
      { key: 'C', text: '吠两声示威，然后拉着你走开', social: 0, avoid: ['large_dogs', 'strangers'] },
    ],
  },
  {
    id: 'q9',
    q: '遛到一半，看见五六只狗在草坪上追着玩，你家狗会？',
    opts: [
      { key: 'A', text: '直接加入，玩到喊不走', social: 2 },
      { key: 'B', text: '在外围看一会儿，混熟了才进去', social: 1 },
      { key: 'C', text: '拉着你绕道走，别靠近', social: 0, avoid: ['crowds'] },
    ],
  },
  {
    id: 'q10',
    q: '遛了二十分钟，你家狗的状态是？',
    opts: [
      { key: 'A', text: '越遛越兴奋，回家还想继续玩' },
      { key: 'B', text: '前半段开心，后半段明显累了，想回家' },
      { key: 'C', text: '一路都有点紧绷，只想快点回家' },
    ],
  },
]);

const AVOID_ORDER = /** @type {const} */ (['large_dogs', 'strangers', 'crowds']);

/**
 * @param {number} questionIndex
 * @param {unknown} key
 */
function optionOf(questionIndex, key) {
  const opt = SCENE_QUESTIONS[questionIndex].opts.find((o) => o.key === key);
  if (!opt) throw new RangeError(`第 ${questionIndex + 8} 题的选项不对：${String(key)}`);
  return opt;
}

/**
 * docs/16 的规则：Q10 选 C 一律低；总分 4 高；总分 3 看 Q10（A 高、B 中）；总分 2 中；0–1 低。
 * @param {number} total Q8＋Q9 社交分（0–4）
 * @param {SceneChoice} q10
 * @returns {SocialBattery}
 */
function batteryOf(total, q10) {
  if (q10 === 'C') return 'low';
  if (total >= 4) return 'high';
  if (total === 3) return q10 === 'A' ? 'high' : 'mid';
  if (total === 2) return 'mid';
  return 'low';
}

/**
 * @param {ReadonlyArray<SceneChoice>} answers 依次是 Q8、Q9、Q10 的选项
 * @param {string} [mbtiType] 第二参考：I 型默认电量不高于「中」（docs/16、docs/23）
 * @returns {{ social_battery: SocialBattery, avoid_tags: AvoidTag[] }}
 */
export function scoreScene(answers, mbtiType) {
  if (!Array.isArray(answers) || answers.length !== SCENE_QUESTIONS.length) {
    throw new RangeError(`场景题要答满 ${SCENE_QUESTIONS.length} 题`);
  }
  const opts = answers.map((key, i) => optionOf(i, key));
  const total = (opts[0].social ?? 0) + (opts[1].social ?? 0);
  const raw = batteryOf(total, answers[2]);
  const introvert = String(mbtiType || '').toUpperCase().startsWith('I');
  const tags = new Set(opts.flatMap((o) => o.avoid ?? []));
  return {
    social_battery: introvert && raw === 'high' ? 'mid' : raw,
    avoid_tags: AVOID_ORDER.filter((t) => tags.has(t)),
  };
}
