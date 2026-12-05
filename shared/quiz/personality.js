/**
 * 性格测验 7 题和 8 型：复用前作小程序（code/miniprogram/pages/quiz/quiz.js 和 utils/personas.js），
 * 题目、算法、8 型文案照搬，不重新设计。项目介绍里要如实写「性格测验复用前作」。
 *
 * 算法：每题选第几个选项（0–3）累加，结果 = PERSONAS[总分 % 8]。
 *
 * @typedef {'ENFP' | 'INFJ' | 'ESTP' | 'ISFJ' | 'ENTP' | 'INFP' | 'ENFJ' | 'ISTP'} MbtiType
 * @typedef {{ type: MbtiType, name: string, tagline: string, tags: string[], quote: string }} Persona
 */

/** @type {ReadonlyArray<{ q: string, opts: string[] }>} */
export const PERSONALITY_QUESTIONS = Object.freeze([
  { q: 'TA 看到陌生人会怎么做？', opts: ['凑上去打招呼', '先躲起来观察', '装作没看见', '出声警告'] },
  { q: 'TA 最喜欢的时间段？', opts: ['清晨最精神', '午后晒太阳', '傍晚玩耍', '深夜蹦迪'] },
  { q: '拿出零食时 TA？', opts: ['立刻冲过来', '矜持地等一等', '先闻一闻', '看都不看'] },
  { q: 'TA 的睡姿通常是？', opts: ['摊成一张饼', '卷成一团', '找个高处', '黏着主人'] },
  { q: '面对新玩具，TA？', opts: ['玩到坏为止', '玩两下就丢', '警惕地绕圈', '完全无视'] },
  { q: '出门 TA 最想？', opts: ['认识新朋友', '探索新路线', '到处找吃的', '赶紧回家'] },
  { q: 'TA 表达爱的方式？', opts: ['蹭蹭你', '送你「礼物」', '安静陪着你', '大声呼唤你'] },
]);

/** 顺序不能改：结果按「总分 % 8」取下标。 @type {ReadonlyArray<Persona>} */
export const PERSONAS = Object.freeze([
  { type: 'ENFP', name: '社交小太阳', tagline: '走到哪嗨到哪，全世界都是 TA 的朋友。', tags: ['超黏人', '自来熟', '精力无限'], quote: '我不是话多，我只是有很多爱想分给你。' },
  { type: 'INFJ', name: '温柔守护者', tagline: '安静、敏感，只对你一个人交付全部温柔。', tags: ['高敏感', '忠诚', '慢热深情'], quote: '我不爱凑热闹，但你难过的时候，我永远是第一个靠过来的那个。' },
  { type: 'ESTP', name: '拆家冒险家', tagline: '精力是核能级别的，家具都怕 TA。', tags: ['精力旺', '爱探索', '闲不住'], quote: '无聊？我的字典里没有。' },
  { type: 'ISFJ', name: '暖心管家', tagline: '规律、乖巧，把「陪着你」当成毕生事业。', tags: ['超听话', '恋家', '安全感担当'], quote: '我记得你每天回家的时间，规律让我安心。' },
  { type: 'ENTP', name: '鬼点子大王', tagline: '聪明得有点过头，每天发明新花样整你。', tags: ['高智商', '爱捣蛋', '花样多'], quote: '门把手？我研究过了。零食罐？我也研究过了。' },
  { type: 'INFP', name: '敏感小诗人', tagline: '内心戏丰富，安静地爱着这个世界。', tags: ['玻璃心', '温柔', '爱发呆'], quote: '我会因为你一个拥抱开心一整周。' },
  { type: 'ENFJ', name: '团宠领袖', tagline: '又会撒娇又会照顾人，家里的气氛担当。', tags: ['高情商', '会读心', '万人迷'], quote: '我知道什么时候该闹、什么时候该乖。' },
  { type: 'ISTP', name: '高冷酷盖', tagline: '表面爱搭不理，其实偷偷观察你一整天。', tags: ['独立', '高冷', '口是心非'], quote: '我不需要时时刻刻黏着你……但我会守在门口。' },
]);

/** @type {ReadonlyArray<MbtiType>} */
export const MBTI_TYPES = Object.freeze(PERSONAS.map((p) => p.type));

/**
 * @param {unknown} type
 * @returns {Persona | null}
 */
export function personaOf(type) {
  const key = String(type || '').trim().toUpperCase();
  return PERSONAS.find((p) => p.type === key) || null;
}

/**
 * @param {ReadonlyArray<number>} picks 每题选了第几个选项（下标即题号）
 * @returns {Persona}
 */
export function personaFromPicks(picks) {
  if (!Array.isArray(picks) || picks.length !== PERSONALITY_QUESTIONS.length) {
    throw new RangeError(`性格测验要答满 ${PERSONALITY_QUESTIONS.length} 题`);
  }
  const score = picks.reduce((sum, pick, i) => {
    if (!Number.isInteger(pick) || pick < 0 || pick >= PERSONALITY_QUESTIONS[i].opts.length) {
      throw new RangeError(`第 ${i + 1} 题的选项不对：${pick}`);
    }
    return sum + pick;
  }, 0);
  return PERSONAS[score % PERSONAS.length];
}
