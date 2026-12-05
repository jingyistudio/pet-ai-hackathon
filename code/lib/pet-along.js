//
// 五行各存在哪——填一次到处用，不另存副本：
//   meet      初次见面 → profile.along.meet（新）
//   habit     小习惯   → profile.boarding.habit（照护卡「作息 · 习惯」那组，拼成「A、B」）
//   fears     怕什么   → profile.boarding.cautions 里「怕：A、B」那一段（「安抚：…」那段归下面 comfort）
//   love      最爱     → profile.along.love（新）
//   signature 招牌动作 → pets.signature_move（主页装修块「招牌动作」那一格，同一个字段）
//   comfort   怎么安抚 → profile.boarding.cautions 里「安抚：A、B」那一段（2026-09-29 起公开）
//   toilet    厕所 / 遛弯 → profile.boarding.toilet（照护卡「厕所 / 遛弯」那组，2026-09-29 起公开）
//
//   以前这两行后台写死不出：白名单只有五个键、fearsOf 还会把「安抚：…」那段吞掉——主人在设置里怎么开都没用。
//   现在和另外五行一样受「朋友也能看到」开关管；**没填就整行不出**（前端对这两行也不拿性格默认句顶上，见 utils/persona-along.js noDefault）。
//   ⚠️ 这改了「谁能看到什么」：隐私补充文档第 3 条那串「怎么跟 TA 相处」的清单要跟着加这两项（下次提审前）。
//
// 开关：profile.along.share = { meet, habit, fears, love, signature, comfort, toilet }，只存真的布尔值；没存＝朋友看得到。
//   对外只走 publicAlong：关掉的那行连主人写的字都不出后台（不靠前端藏）。
//   照护卡（api/pet/boarding.js）是给帮忙照看的人的，不受这个开关管——他们本来就该知道 TA 怕什么。
//
// 内容安全：meet / love 在 PATCH / 建宠时和别的公开文字一起送检（api/pets/[petId].js、api/pets/index.js）；
//   habit / cautions 作为 boarding 的字一直在送检；signature_move 在 PATCH 送检。

export const ALONG_KEYS = ['meet', 'habit', 'fears', 'love', 'signature', 'comfort', 'toilet'];
const TEXT_MAX = 60;

function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null; }
function str(v, n) { return String(v == null ? '' : v).trim().slice(0, n || TEXT_MAX); }

// 前端送来的 profile.along → 只收认得的键。非法输入返回 null（cleanProfile 据此不写这个键）。
//   profile 在 PATCH 里是顶层浅合并：along 整个键被替换，前端每次都送完整的一份（两段字 + 全部开关）。
export function cleanAlong(a) {
  const o = obj(a);
  if (!o) return null;
  const sh = obj(o.share) || {};
  const share = {};
  ALONG_KEYS.forEach((k) => { if (typeof sh[k] === 'boolean') share[k] = sh[k]; });
  return { meet: str(o.meet), love: str(o.love), share };
}

// 照护卡 cautions（「怕：A、B；安抚：C、D」）里「怕什么」那一段。
//   老卡没写「怕：」前缀、也没有「安抚：」的整段当「怕什么」——和小程序 pages/persona、pages/care 同一个拆法。
export function fearsOf(cautions) {
  const c = String(cautions || '').trim();
  if (!c) return '';
  const fear = /怕[：:]\s*([^；;]+)/.exec(c);
  if (fear) return fear[1].trim();
  return /安抚[：:]/.test(c) ? '' : c;
}

// 照护卡 cautions 里「安抚：A、B」那一段（和小程序 utils/persona-along.js comfortOf 同一个拆法）
export function comfortOf(cautions) {
  const m = /安抚[：:]\s*([^；;]+)/.exec(String(cautions || '').trim());
  return m ? m[1].trim() : '';
}

// 朋友主页 / 分享出去的性格页拿到的那份：{ rows: { key: 主人写的字 }, hidden: [关掉的 key] }。
//   rows 里只有「开着且主人写过」的行；没写过的行前端用性格默认的那句补，关掉的行前端整行不摆。
export function publicAlong(pet) {
  const p = obj(pet && pet.profile) || {};
  const al = cleanAlong(p.along) || { meet: '', love: '', share: {} };
  const b = obj(p.boarding) || {};
  const texts = {
    meet: al.meet,
    habit: str(b.habit, 300),
    fears: fearsOf(b.cautions),
    love: al.love,
    signature: str(pet && pet.signatureMove, 40),
    comfort: str(comfortOf(b.cautions), 120),
    toilet: str(b.toilet, 200),
  };
  const hidden = ALONG_KEYS.filter((k) => al.share[k] === false);
  const rows = {};
  ALONG_KEYS.forEach((k) => { if (hidden.indexOf(k) < 0 && texts[k]) rows[k] = texts[k]; });
  return { rows, hidden };
}
