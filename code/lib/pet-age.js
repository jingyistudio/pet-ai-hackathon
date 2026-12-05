//   只给「N 岁 / N 个月 / N 周」，不给生日；推不出来就是空串（不拿「幼年 / 成年」这种年龄段凑）。
//   这是唯一一份推法：朋友主页读公开接口的 identity.line；主人主页「朋友看到的样子」也直接问公开接口拿这一份
//   （pet.js _loadPublicAge），不在手机上另算——后台没部署时两边都没有年龄，部署后两边一起有。
//   推法和主人自己看的年龄（miniprogram/utils/assistant-hook.js ageText）同一套阈值：服务器上存的生日 profile.birthday
//   （YYYY-MM-DD、在今天或以前）优先 → 建档时写的年龄文字兜底（「2 岁」「5 个月」）。「今天」按北京时间算。
//   例子在 scripts/test-visitor-persona.mjs；09-19 起「会长大 / 区间 / 半岁」的例子在 scripts/test-profile-back-0919.mjs。
//
// 2026-09-19 · M-AGE 三处修正（后台部署前改掉，朋友主页一上线就是对的）：
//   ① 年龄文字会跟着长大：「2 个月」是【写下那天】的年龄，不是今天的。天数＝写下的天数＋写下那天到今天过了多少天。
//      写下那天＝profile.ageAsOf（api/pets/[petId].js 在年龄真的变了时由服务端记，北京时间），
//      没有这个键的老数据用建档那天 created_at（犬舍录入台、建档时写年龄的都正好是那天）。
//      🔴 别用 updated_at：改名、改任何资料都会刷新它，年龄会被重新清零。
//      🔴 也别把估出来的生日写进 profile.birthday：lib/reminders.js 按生日推提醒、主人页面也当真生日显示，会造出日期错的提醒。
//   ② 区间一律当年龄不明（「1 岁以内」「3-7 岁」「7 岁以上」）：以前正则会抠出上界，把 2 个月的小猫显示成「1 岁」。
//      和 lib/reminders.js ageInDays 同一条正则，两边必须一致。🔴 别为了「10 岁以上」给「以上」开口子，那会把区间一起放进来。
//   ③ 「半岁」（建档 chips 里有这一档，里面没有数字）认成 180 天。
//   lib/pet-facts.js 的品种阶段也用这一份（petAgeDays），AI 和朋友主页看到的是同一个年龄。

const DAY = 86400000;
const RANGE = /以内|以下|以上|不到|左右|大概|约|~|～|-|—|至/;

// 北京时间的日历日 → 当天 0 点的 UTC 毫秒（只拿来相减算天数）。
function bjDay(now) {
  const bj = new Date(now.getTime() + 8 * 3600 * 1000);
  return Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate());
}
// 'YYYY-MM-DD' 照字面；Date / ISO 时间戳按北京时间落到哪一天。解析不了返回 null。
function dayOf(v) {
  if (v == null || v === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v).trim());
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const t = (v instanceof Date) ? v.getTime() : new Date(v).getTime();
  return Number.isFinite(t) ? bjDay(new Date(t)) : null;
}

// 服务端记「年龄是哪天写的」用：北京时间今天 YYYY-MM-DD。
export function ageAsOfToday(now = new Date()) {
  return new Date(bjDay(now)).toISOString().slice(0, 10);
}

// 年龄文字 → 写下那天的天数；区间 / 认不出返回 null。
export function ageTextDays(ageText) {
  const s = String(ageText == null ? '' : ageText).trim();
  if (!s || RANGE.test(s)) return null;
  if (/^半\s*岁$/.test(s)) return 180;
  const mYear = /(\d+(?:\.\d+)?)\s*(?:岁|周?年)/.exec(s);
  const mMonth = /(\d+(?:\.\d+)?)\s*个?月/.exec(s);
  if (mYear) return Math.round(parseFloat(mYear[1]) * 365);
  if (mMonth) return Math.round(parseFloat(mMonth[1]) * 30);
  return null;
}

// 这只宠物今天多少天大：生日优先，年龄文字 + 写下以后过的天数兜底；都推不出返回 null。
export function petAgeDays(pet, now = new Date()) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const today = bjDay(now);
  const bd = String(p.birthday || (pet && pet.birthday) || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(bd)) {
    const days = Math.round((today - dayOf(bd)) / DAY);
    if (days >= 0) return days; // 生日写在将来 = 填错了，退回去看年龄文字
  }
  const base = ageTextDays((pet && pet.age) || p.age || '');
  if (base == null) return null;
  const since = dayOf(p.ageAsOf) ?? dayOf(pet && (pet.createdAt || pet.created_at));
  const grown = since == null ? 0 : Math.max(0, Math.round((today - since) / DAY));
  return base + grown;
}

export function publicAgeText(pet, now = new Date()) {
  const days = petAgeDays(pet, now);
  if (days == null) return '';
  if (days < 60) return Math.max(1, Math.round(days / 7)) + ' 周';
  if (days < 365) return Math.max(1, Math.round(days / 30)) + ' 个月';
  return Math.floor(days / 365) + ' 岁'; // 只到整岁，和主人主页同一个精度
}
