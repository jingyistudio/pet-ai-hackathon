//
//
// 🔴 解锁的是哪两样（2026-10-04 核代码后更正设计文档的前提）：
//   ① 生成「会动」（待机呼吸 idle_webp/gif）——/api/genai/video。⚠️ 呼吸【不是】人人都有的现成底座：
//      它只在用户点「让 TA 动起来」时花钱生成，新建的宠物没有。所以「能不能生成呼吸」本身就是要锁的。
//      已经有呼吸的老宠物照常动（展示不锁，只锁「再生成」）。
//   ② 本领动作切片（pet.skillClips）的显示——主人、朋友、家人三处都只在【这只绑了牌】时才下发。
//
// 🔴 凭据是 pet_tags（金属身份牌，lib/pet-tag.js），不是领取卡（/api/pet/claim）、也不是 nfc_tokens（名片卡）。
//   「这只现在绑着牌」＝ pet_tags 里有一行 status='bound' AND pet_id=这只。一只可以绑好几块，有一块就算。
//   解绑 / 「不是我的」/ 报丢 → pet_id 清空，解锁跟着没；转给新主人 → 牌还绑着，新主人继续有；家人看的就是主人这只。
//
// 🔴 界面上不许出现做不出来的技能——不是灰掉，是干脆不显示（2026-10-04 同一天栽过三次）。
//   所以下面的过滤是「三个都满足才下发」：绑了牌 ＋ 这个物种能做这个动作 ＋ 这只真有这段切片（webp 和 gif 两份都在）。

import { sql } from './db.js';

// 物种 → 能做的动作（本领名必须和 lib/pet-skills.js 一字不差，前端按名字找切片）。不在表里＝空＝只有呼吸。
//   挥手要一只抬得起来的前爪，转圈要能四足原地转；呼吸所有活物都成立（呼吸不走这张表）。
//   物种码＝App 能写进 pets.species 的那 11 个英文码（miniprogram/utils/field-chips.js）。
//   将来加一个物种只是加一行，不改逻辑。
// 🔴 只开我们确定的狗、猫；其余 9 个物种码先空（兔/仓鼠能转圈也先不开）——物种真实分布还没拉到
//   （本机没有库连接串；这批加了管理员只读统计 /api/admin/species-stats，部署后看真数再一行行加），不凭想象排。
//   空＝只有呼吸（老宠物已有的照常动；绑了牌能生成呼吸），不摆任何做不出来的技能。
//   这几个有通用口令 prompts/skill-*-v1.md、能自动出片（lib/skill-anim.js 也只认这张表）。以后加作揖 / 坐下要新口令 + 人工验。
export const ANIM_SKILLS_BY_SPECIES = {
  dog: ['握手', '击掌', '转圈', '趴下'],
  cat: ['握手', '击掌', '转圈'],
};

export function allowedAnimSkills(species) {
  return ANIM_SKILLS_BY_SPECIES[String(species || '').trim()] || [];
}

/**
 * 只留下【绑了牌 ＋ 这个物种能做 ＋ 两份文件都在】的切片。一个都不剩就回 null（前端照旧只蹦一下、不摆这颗动作）。
 * @param {Object<string,{webp:string,gif:string}>|null} clips 这只原有的切片（本领名 → {webp,gif}）
 * @param {string} species
 * @param {boolean} unlocked 这只现在是否绑着金属牌
 */
export function filterUnlockedClips(clips, species, unlocked) {
  if (!unlocked || !clips || typeof clips !== 'object') return null;
  const allow = allowedAnimSkills(species);
  const out = {};
  for (const name of allow) {
    const c = clips[name];
    if (c && c.webp && c.gif) out[name] = c;
  }
  return Object.keys(out).length ? out : null;
}

// ── 生成「会动」的总规则（视频接口的闸和 /api/me 给前端的显隐，都只认这一个函数，别各写一遍）──────────
//   云托管环境变量两个开关（都不设＝默认＝按绑定解锁）：
//     USER_VIDEO_GEN_ENABLED=1 → 对所有人放开，不用绑牌（10-02 那把「一键开回」的钥匙，语义不变）
//     USER_VIDEO_GEN_KILL=1    → 总闸：除管理员 / dev 档外谁都不能生成，绑了牌也不行（出事时一键全停）
const ON = /^(1|true|on|yes)$/i;
export function videoGenEnv() {
  return {
    openAll: ON.test(String(process.env.USER_VIDEO_GEN_ENABLED || '')),
    kill: ON.test(String(process.env.USER_VIDEO_GEN_KILL || '')),
  };
}

/**
 * 这只现在能不能生成「会动」。
 * @param {{unlimited:boolean, unlocked:boolean}} o unlimited＝管理员/dev 档；unlocked＝这只绑着金属牌（pet.animUnlocked）
 */
export function canGenerateVideo({ unlimited, unlocked }) {
  if (unlimited) return true;
  const e = videoGenEnv();
  if (e.kill) return false;
  return e.openAll || !!unlocked;
}

/** 这一只现在是否绑着金属牌（视频闸等只认一只的地方用；读宠物时 lib/pets.js 已经顺手查好放在 pet.animUnlocked）。 */
export async function petHasBoundTag(petId) {
  if (!petId) return false;
  const { rows } = await sql`SELECT 1 FROM pet_tags WHERE pet_id = ${String(petId)} AND status = 'bound' LIMIT 1`;
  return rows.length > 0;
}
