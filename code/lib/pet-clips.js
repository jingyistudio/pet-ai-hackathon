// lib/pet-clips.js — 给某一只宠物「预置」的一套动作切片（待机 / 各个本领）。
//
//   宠物主页右排那几颗「会的本领」，点下去原本只是蹦一下 + 说句话
//   （`pages/pet/pet.js` `_onSkillAct` 原注释写得很老实：「不是真的握手动画（逐项做视频要花出片的钱）」）。
//   现在 72 号这只已经用出片流水线做出了四段真动作（待机 / 握手 / 击掌 / 转圈，
//   → 这份表就是「哪只宠物有哪几段现成切片」，由后台随 /api/me、/api/pet 一起发给前端。
//
// 🔴 为什么按 petId 精确匹配，不按名字：
//   名字会重（以后别人也可能养一只叫「72号」的），按名字匹配会把这只狗的动画串到别人身上。
//   petId 是系统里唯一的，不会串。
//
// ⚠️ 这是【第一版·配置表】，不是最终形态：
//   长远做法是每只宠物自己生成、存进 pets 表（和 idle_webp/idle_gif 一样）。
//   现在只有这一只有素材，先用配置表让它真的能动起来；等做成人人可用时，
//   把这份表换成读数据库即可，前端那一层（pet.skillClips）不用改。
//   ⚠️ 改这份表要重新部署才生效（它在后端）；素材本身也在后端 media/，同理。

const PUBLIC_BASE = (process.env.CONTAINER_PUBLIC_BASE
  || 'https://your-service.example.com').replace(/\/$/, '');

// 换素材就把它 +1：微信和 CDN 会缓存图，文件名不变而内容变了，用户那边可能一直看到旧的。
const CACHE_V = 'v4';   // 现在是 v4＝2026-09-30 晚 豆丁丁四段安卓版也换高清（同名换内容，不加一手机上会一直是旧的）
                       // v3＝2026-09-30 72 号安卓版换高清；v2＝2026-09-29 三段本领对着 72 号自己那段待机重出（750×600 宽画布）

// petId → 这一只的切片。`dir` 是 media/ 下的目录，`files` 是不带扩展名的文件名。
//   每个名字都要同时有 .webp（iOS）和 .gif（安卓）两份 —— 安卓不动 webp，见 utils/petMedia.js pickAnim。
//   本领那几项的 key **必须和 lib/pet-skills.js 里的本领名一字不差**，否则前端对不上。
const PRESET = {
  //   https://m.example.com/t/TOKEN → 在开发者工具里用这块牌打开小程序 → 落到 visitor?petId=pet_DEMO_72、名字「72号」。
  //   填在这里之后：主人自己（/api/me、/api/pets 走 lib/pets.js rowToPet）和朋友（/api/pet/public）都拿得到，朋友点本领也会真动。
  //      （tools/pet-video-pipeline/gen-skill-set.mjs）。media/pets/72/72-idle.* 是 09-27 另做的那段，和新本领接不上，别再挂回来。
  //   09-30 那天它的安卓版待机临时从这里换成高清（idleGifHq）；当晚「批量换高清」（lib/regif-idle.js）把库里的
  //   idle_gif 直接换成云上的高清版之后拆掉了——现在所有宠物都走同一条路，这里不再有特殊照顾。
  'pet_DEMO_72': { dir: 'pets/72', idle: null, skills: { '握手': '72-shake', '击掌': '72-highfive', '转圈': '72-spin' } },
  //   它挑的本领是 握手 / 趴下 / 转圈，所以出了这三段；击掌也出了一段备着（改成击掌就能直接动）。
  //   petId 由开发者工具管理员号调 /api/admin/pet-hide?q=豆丁丁 查到；待机用它自己那段。
  'pet_DEMO_ddd': { dir: 'pets/ddd', idle: null, skills: { '握手': 'ddd-shake', '击掌': 'ddd-highfive', '趴下': 'ddd-liedown', '转圈': 'ddd-spin' } },
};

// 🔴 退而求其次的那条路（2026-09-28）：**只对管理员自己的宠物、按名字匹配。**
//   （`#小程序://moodmold/XXXX/`），那是微信自己的钥匙，**里面没有 petId，解不开**。
//      拿到 petId 之后填上面的 PRESET，就能对所有人生效——**那才是正路，这条是为了今晚能在手机上真点。**
const ADMIN_PRESET_BY_NAME = {
  '72号': { dir: 'pets/72', idle: null, skills: { '握手': '72-shake', '击掌': '72-highfive', '转圈': '72-spin' } },
};

export function clipUrlPair(dir, name) { return pair(dir, name); }
function pair(dir, name) {
  const base = `${PUBLIC_BASE}/media/${dir}/${name}`;
  return { webp: `${base}.webp?${CACHE_V}`, gif: `${base}.gif?${CACHE_V}` };
}

/**
 * 这只宠物有没有预置切片。
 * @param {string} petId
 * @returns {{idle: {webp:string,gif:string}, skills: Object<string,{webp:string,gif:string}>}|null}
 */
export function presetClipsFor(petId, lookFrom) {
  // lookFrom（2026-10-01）：管理员「复制形象」工具把某只宠物的形象复制到自己名下一只时，会在那只的
  //   provision.lookFrom 记下形象来自哪只源宠物。本表按 petId 查不到自己 → 回落到源那只的切片。
  //   这样每复制一只都不用再改这张表 / 再部署，复制完就会动（见 api/admin/pet-copy-look.js）。
  const cfg = (petId && PRESET[petId]) || (lookFrom && PRESET[lookFrom]) || null;
  if (!cfg) return null;
  const skills = {};
  for (const [label, name] of Object.entries(cfg.skills || {})) skills[label] = pair(cfg.dir, name);
  return {
    idle: cfg.idle ? pair(cfg.dir, cfg.idle) : null,
    skills,
  };
}

// ── 2026-10-04 · 切片搬进数据库（「会动按绑定解锁」的前提）────────────────────────
//   pets.skill_clips（JSONB，lib/db.js ensureSchema 建列并把上面 PRESET 两只迁进去）存的形状和 PRESET 一项一样：
//     { "dir": "pets/72", "skills": { "握手": "72-shake", "转圈": "72-spin" } }
//   只存目录 + 文件名、不存整条 URL：读的时候再拼 PUBLIC_BASE 和 CACHE_V，换素材 bump CACHE_V 照样全员生效。
//   以后给某只加切片＝写这一列，不用改代码、不用部署（素材文件本身仍在后端 media/，那个要随部署上）。
//   读取顺序：库里这只自己的 → 没有就回落上面 PRESET（含 lookFrom 复制形象的回落），老行为一点不变。
//   ⚠️ 这里只管「这只有哪些切片」；给不给下发（绑没绑牌、物种能不能做）由 lib/pet-unlock.js filterUnlockedClips 决定。

/** 迁移用：PRESET 原样导出，ensureSchema 据此把存量两只写进 pets.skill_clips（只写还空着的）。 */
export const PRESET_SEED = PRESET;

function clipsFromStored(stored) {
  let s = stored;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  // 新格式（2026-10-08 技能动画批，用户自己出的片在 COS）：{ v:2, clips:{ 本领名:{ webp, gif } } }，存的就是全地址。
  if (s && s.v === 2 && s.clips && typeof s.clips === 'object') {
    const out = {};
    for (const [label, c] of Object.entries(s.clips)) {
      if (c && /^https?:\/\//.test(String(c.webp || '')) && /^https?:\/\//.test(String(c.gif || ''))) out[label] = { webp: String(c.webp), gif: String(c.gif), ...(Number.isFinite(Number(c.ms)) && Number(c.ms) >= 1000 && Number(c.ms) <= 30000 ? { ms: Math.round(Number(c.ms)) } : {}) }; // ms：这一段多长（2026-10-19 晚起有）
    }
    return Object.keys(out).length ? out : null;
  }
  if (!s || typeof s !== 'object' || !s.dir || !s.skills || typeof s.skills !== 'object') return null;
  const out = {};
  for (const [label, name] of Object.entries(s.skills)) {
    if (typeof name === 'string' && name) out[label] = pair(String(s.dir), name);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 这只宠物的本领切片（本领名 → {webp,gif}），还没过「绑没绑牌 / 物种」那道闸。没有就回 null。
 * @param {object} row pets 表原始行（读 skill_clips 列）
 * @param {string|null} lookFrom 形象复制来源 petId（回落 PRESET 用）
 */
export function skillClipsForRow(row, lookFrom) {
  // 库里存的是 v2（主人自己做的片，或换了样子以后的「一段都没有」· 排 bug 1-3）→ 只认库里的，不回落预置：预置是旧样子。
  let s = row && row.skill_clips;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  if (s && typeof s === 'object' && s.v === 2) return clipsFromStored(s);
  return clipsFromStored(row && row.skill_clips)
    || ((presetClipsFor(row && row.id, lookFrom) || {}).skills || null);
}

/** 有没有为这只宠物配过（给日志/自检用，别拿它当权限判断）。 */
export function hasPresetClips(petId, lookFrom) { return !!((petId && PRESET[petId]) || (lookFrom && PRESET[lookFrom])); }

/**
 * 管理员自己的宠物、按名字取预置切片。**只给 /api/me 这种已经确认了调用者身份的地方用。**
 * @param {boolean} isAdmin 调用方是不是管理员（由调用处用 isQuotaAdmin(openid) 判定，这里不自己判，免得两处判定不一致）
 * @param {string} name 宠物名字
 */
export function adminPresetClipsByName(isAdmin, name) {
  if (!isAdmin || !name) return null;
  const cfg = ADMIN_PRESET_BY_NAME[String(name).trim()];
  if (!cfg) return null;
  const skills = {};
  for (const [label, file] of Object.entries(cfg.skills || {})) skills[label] = pair(cfg.dir, file);
  return { idle: cfg.idle ? pair(cfg.dir, cfg.idle) : null, skills };
}
