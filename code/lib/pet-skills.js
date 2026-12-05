// lib/pet-skills.js —— 宠物「会的本领」白名单（后台唯一一份）。
//
//   挑了以后主人主页右排替换写死的「撒娇 / 蹦跳」、照护卡舞台右边、朋友主页名字下面，三处显示同一份。
//
// 为什么只给清单、不开自由填写：存进 pets.profile.skills 的只可能是下面这些词 → 不用过内容检测，
//   对外（照护卡 api/pet/boarding.js、公开主页 api/pet/public.js）也只经 cleanSkills 这一道再给出去。
//   🔴 这是 profile 里唯一对外公开的一项（profile 其余都是私域）：主人自己挑、只会是清单里的词。
//
// 🔴 这份清单和小程序 miniprogram/utils/pet-skills.js 必须逐字一致（后台只收这里有的词，
//    小程序多一个词就会「点了存不上」）。改一边就改另一边，scripts/test-pet-skills.mjs 会对两份。
//    按钮下面的字最多 4 个（40px 圆钮下 10px 字，照护卡实测 4 个字放得下）。

export const SKILLS_BY_SPECIES = {
  dog: ['坐下', '握手', '趴下', '等一下', '转圈', '击掌', '作揖', '随叫随到', '捡球', '定点如厕'],
  cat: ['击掌', '握手', '坐下', '转圈', '随叫随到', '让抱抱', '用猫砂盆'],
};

export const MAX_SKILLS = 3;

const KNOWN = new Set(Object.values(SKILLS_BY_SPECIES).flat());

// 只认清单里的词、去空白、去重、最多 3 样，保持主人挑的先后。不是数组＝当作没挑（空数组）。
//   不按物种再筛一遍：物种可能后改，存下的词本身都安全；显示哪几样由前端按当前物种决定。
export function cleanSkills(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const s of v) {
    const t = typeof s === 'string' ? s.trim() : '';
    if (t && KNOWN.has(t) && !out.includes(t)) out.push(t);
    if (out.length >= MAX_SKILLS) break;
  }
  return out;
}
