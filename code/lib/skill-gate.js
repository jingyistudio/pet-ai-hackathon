//
//     老版本前端点了回 disabled、不派活、不花钱。
//   · SKILL_GEN_OPEN=1：放给所有人。
//   · SKILL_GEN_KILL=1：谁都停，管理员也停（应急：加工厂又坏了）。优先于上面两条。
// 藏的时候 /api/me 的 skillGen 不给 null，给 left=0 / pending=false / learning=[]（见 api/me）：null 会让 1.3.7 / 1.3.9 / 1.4.0 前端
//   退回本机记的 mm_skill_task_<宠物>、继续显示「学着呢」最多 2 小时；left=0 时「做成动作」那颗自己消失（前端 Number(sg.left) > 0）、
//   本机的「学着呢」被清掉（sg && !sg.pending）。不用发新版。
// 在飞的单不受影响：/api/me 照常对账结账（reconcileOwnerSkills 在判断之前跑）、/api/genai/task 照常回进度。
// ⚠️ 本文件不 import 任何东西（好测；/api/me 同步判断用）。
const ON = /^(1|true|on|yes)$/i;

//   改之前就领过的照旧 3 段（pets.skill_free_n 在领的那一刻记下，老的补记成 3，见 lib/db.js）。管理员不受限。
//   等对用户放开的那次部署（1.4.0 已发布、文案是 2 段、验收过）再改成 2，同时把 SKILL_GEN_OPEN 的默认值改掉——不为这个单独多部署一次。
//   送几段是领牌那一刻记进 pets.skill_free_n 的：这段时间新领的记 3，以后改成 2 也不会动到他们。
export const GIFT_SKILL_CLIPS = 3;
export const LEGACY_GIFT_SKILL_CLIPS = 3;
// 这只送了几段：库里记的为准；没记（读不到这一列的老查询 / 还没领）按老规矩 3——只用来算「还剩几段」，没领的本来就做不了。
export function freeSkillClipsOf(row) {
  const n = Number(row && row.skill_free_n);
  return Number.isFinite(n) && n > 0 ? n : LEGACY_GIFT_SKILL_CLIPS;
}

export function skillGenKilled(env = process.env) {
  return ON.test(String(env.SKILL_GEN_KILL || '').trim());
}

export function skillGenOpenAll(env = process.env) {
  return ON.test(String(env.SKILL_GEN_OPEN || '').trim());
}

// admin：这个人是不是管理员（lib/quota.js isQuotaAdmin(openid)，按 ADMIN_OPENIDS）。
//   首尾帧那套（gen-skill-set 转圈改首尾帧 + 多帧视觉判断）在图图和 722 上都过了才放开。默认关：普通用户 /api/me 的 animatable、
//   /api/genai/skill 都不出转圈（狗从握手 / 击掌 / 趴下里选，猫握手 / 击掌）；管理员照样能做（方便试）；SKILL_SPIN_ENABLED=1 放给所有人。
//   已经做出来的转圈片照常显示、不删（显示只看 lib/pet-unlock.js filterUnlockedClips 那张全表）。
export const SPIN_SKILL = '转圈';
export function skillSpinOpenFor({ admin } = {}, env = process.env) {
  return !!admin || ON.test(String(env.SKILL_SPIN_ENABLED || '').trim());
}

export function skillGenOpenFor({ admin } = {}, env = process.env) {
  if (skillGenKilled(env)) return false;
  return !!admin || skillGenOpenAll(env);
}

export default { skillGenKilled, skillGenOpenAll, skillGenOpenFor, GIFT_SKILL_CLIPS, LEGACY_GIFT_SKILL_CLIPS, freeSkillClipsOf };
