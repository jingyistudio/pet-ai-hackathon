import { sql } from './db.js';
import { resolveStoredMediaUrl } from './pet-media.js';
import { presetClipsFor, skillClipsForRow } from './pet-clips.js';
import { filterUnlockedClips } from './pet-unlock.js';

// 「这只现在绑着金属身份牌」——跟宠物同一条查询顺手查出来（别为它单独再打一次库）。
//   读宠物给前端的两条主路（getPetById / getPetsByOwner）都带上它，rowToPet 据此决定 skillClips 给不给、animUnlocked 是真是假。
//   别的地方自己 SELECT * 再 rowToPet（建宠物的回包、提醒 cron）没带这一列＝按「没绑」算：新建的宠物本来就没绑，cron 不用切片。
//   规则见 lib/pet-unlock.js 抬头。
//   ⚠️ 两条查询里各写一遍 EXISTS（@vercel/postgres 的 sql 标签不支持嵌套片段，套进去会被当成参数值）。

// 读这只宠物形象的「来自哪只」（管理员复制形象工具写在 provision.lookFrom；见 lib/pet-clips.js / api/admin/pet-copy-look.js）。
function lookFromOf(row) {
  let p = row && row.provision;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = null; } }
  return (p && typeof p === 'object' && !Array.isArray(p) && p.lookFrom) ? p.lookFrom : null;
}

// 这只有没有配本领真动作切片（至少一段）
function hasPresetSkills(row) {
  const p = row && presetClipsFor(row.id, lookFromOf(row));
  return !!(p && p.skills && Object.keys(p.skills).length);
}
import { nanoid } from 'nanoid';

function resolveClipMap(map) {
  if (!map || typeof map !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(map)) {
    if (typeof value === 'string') out[key] = resolveStoredMediaUrl(value);
  }
  return out;
}

function normalizeProfile(profile) {
  return profile && typeof profile === 'object' && !Array.isArray(profile) ? profile : {};
}

// 配了本领切片、主人又【从来没挑过】本领的宠物：默认就挑上有真动作的那几样（最多 3 样）。
function withPresetSkills(row, profile) {
  if (!hasPresetSkills(row)) return profile;
  if (Array.isArray(profile.skills) && profile.skills.length) return profile;
  return Object.assign({}, profile, { skills: Object.keys(presetClipsFor(row.id, lookFromOf(row)).skills).slice(0, 3) });
}

export function rowToPet(row) {
  if (!row) return null;
  const lf = lookFromOf(row); // 形象复制来源（有则本领切片回落到源那只）
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    species: row.species,
    age: row.age,
    breed: row.breed,
    color: row.color,
    mood: row.mood,
    moodEmoji: row.mood_emoji,
    personaType: row.persona_type,
    personaName: row.persona_name,
    personaEmoji: row.persona_emoji,
    personaTagline: row.persona_tagline,
    personaMatch: row.persona_match,
    personaStars: row.persona_stars,
    tags: row.tags || [],
    declaration: row.declaration,
    signatureMove: row.signature_move || null, // 招牌动作(编辑名片可填,如「歪头杀」)
    bio: row.bio || null, // P0-4 灵魂小传(一句话故事;可手填或 AI 生成)
    homeLayout: Array.isArray(row.home_layout) ? row.home_layout : [], // 主页装修块布局(顺序/尺寸/类型)
    profile: withPresetSkills(row, normalizeProfile(row.profile)), // P2 私域基础资料：给主人/寄养卡用，公开接口需显式剔除（本领默认值见 withPresetSkills）

    imageUrl: resolveStoredMediaUrl(row.image_url),
    imageUrlRaw: row.image_url || null, // 原始存储值(未 resolve)，供内容安全 gate 匹配 media_assets.blob_url
    videos: resolveClipMap(row.videos || {}),
    videoFallback: resolveClipMap(row.video_fallback || {}),
    // 透明会动名片：worker(gen-fullchain)产出的 idle 透明动画(COS 稳定 URL)；前端 pickAnim(idleWebp,idleGif) 按平台选。
    // ⚠️ 必须只在「确有值」时 resolve：resolveStoredMediaUrl(null) 会兜底成【默认头像=官方咪咪】，
    //   若把它套到 idle 上，用户没生成会动版的宠物就会显示官方咪咪当成「我的宠物」(2026-06-25 bug 根因)。
    //   idle 没生成就保持空 → 前端 pickAnim 得空 → 显示用户自己的静态头像，绝不串成官方猫。
    //   预置切片（lib/pet-clips.js）只在【这只自己没生成过会动版】时顶上：
    //   主人自己生成的那一版永远优先，我们预置的只是"还没有的时候先有的看"。
    idleWebp: row.idle_webp ? resolveStoredMediaUrl(row.idle_webp) : ((presetClipsFor(row.id, lf) || {}).idle || {}).webp || null,
    idleGif: row.idle_gif ? resolveStoredMediaUrl(row.idle_gif) : ((presetClipsFor(row.id, lf) || {}).idle || {}).gif || null,
    // 「会的本领」点下去要播的那几段（本领名 → {webp, gif}）。没有就是 null，前端照旧只蹦一下。
    //   ⚠️ 公开接口（朋友看的主页）要不要带它，跟着 idleWebp 的口径走即可——它和会动版是同一类东西。
    //   🔴 2026-10-04「会动按绑定解锁」：只有【绑着金属牌 ＋ 物种能做 ＋ 切片两份都在】的才下发（lib/pet-unlock.js）。
    //      主人（/api/me、/api/pets、/api/pets/:id）、朋友（/api/pet/public）、家人（familyPetView）都从这里拿，一处闸全到。
    skillClips: filterUnlockedClips(skillClipsForRow(row, lf), row.species, row.tag_bound === true),
    // 这只现在绑着金属身份牌吗（＝「会动」解锁了没）。只有带了 tag_bound 列的查询才可能是 true，见文件头 getPetById/getPetsByOwner。
    animUnlocked: row.tag_bound === true,
    // 挂牌送的那份（1 段呼吸 + 3 段动作）是不是送给了这只（排 bug 3-5 / 6-4 · pets.gift_tag_id）：
    //   生成新的呼吸 / 动作要「绑着牌 + 领过这份」；已经做好的照旧只看绑没绑（animUnlocked）。内部用，公开接口不下发。
    giftClaimed: !!row.gift_tag_id,
    lookFrom: lf, // 形象复制来源 petId（内部用：公开接口不下发，仅 presetClipsFor 回落时用）
    poster: row.idle_poster ? resolveStoredMediaUrl(row.idle_poster) : null, // 会动版首帧静态图(占位,与视频完全重合)
    videoGenCount: row.video_gen_count || 0, // 会动版已生成次数(成本闸门;前端按 < 上限 决定是否显示生成/重做按钮)
    // 「这只现在正在做会动版」：后台（pets.pending_video_job）是唯一权威。
    //   前端那份「在飞任务」只记在这台手机、这次安装里，闪退 / 清缓存 / 换台手机就没了——
    //   小程序闪退，重开进来什么都看不见）。带上它，进页面就能接着盯，按钮也不会又冒出来。
    //   还只是占位（名额占了、活还没派出去，见 lib/petvideo-jobs.js RESERVE_PREFIX）时只说「在做」、不给任务号。
    pendingVideo: row.pending_video_job
      ? {
          job: String(row.pending_video_job).startsWith('~r:') ? '' : String(row.pending_video_job),
          at: row.pending_video_at ? new Date(row.pending_video_at).getTime() : 0,
        }
      : null,
    scene: row.scene || null,
    status: row.status,
    hiddenAt: row.hidden_at || null, // 管理员藏起来的时间（api/admin/pet-hide.js）；有值＝外人打开主页当它不存在
    ownershipVersion: Number(row.ownership_version || 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // 2026-09-19 · M-AGE：告诉新版小程序「这个后台的年龄会按写下那天往上长」（lib/pet-age.js / lib/reminders.js 按
    //   profile.ageAsOf，没有就按建档日 createdAt）。首页成长气泡（utils/assistant-hook.js）见到它才跟着长，
    //   老后台（v98）没有这个键 → 气泡照老算法不长，和对话页里后台给的那一档对得上。老版本前端不认、忽略即可。
    ageGrows: true,
  };
}

export async function getPetById(petId) {
  const { rows } = await sql`
    SELECT p.*, EXISTS (SELECT 1 FROM pet_tags g WHERE g.pet_id = p.id AND g.status = 'bound') AS tag_bound
    FROM pets p WHERE p.id = ${petId} LIMIT 1
  `;
  return rowToPet(rows[0]);
}

export async function getPetByOwner(ownerId) {
  const pets = await getPetsByOwner(ownerId);
  return pets[0] || null;
}

export async function getPetsByOwner(ownerId) {
  const { rows } = await sql`
    SELECT p.*, EXISTS (SELECT 1 FROM pet_tags g WHERE g.pet_id = p.id AND g.status = 'bound') AS tag_bound
    FROM pets p WHERE p.owner_id = ${ownerId}::uuid ORDER BY p.created_at ASC, p.id ASC
  `;
  return rows.map(rowToPet);
}

export async function getNfcToken(token) {
  const { rows } = await sql`
    SELECT * FROM nfc_tokens WHERE token = ${token} AND status = 'active' LIMIT 1
  `;
  return rows[0] || null;
}

export async function getNfcTokenForPet(petId) {
  const { rows } = await sql`
    SELECT * FROM nfc_tokens
    WHERE pet_id = ${petId} AND status = 'active'
    ORDER BY created_at ASC LIMIT 1
  `;
  return rows[0] || null;
}

// 给实体卡准备一个稳定、可撤销的短 token。只允许宠物主人调用的路由使用它。
export async function ensureNfcToken(petId, ownerId) {
  const existing = await getNfcTokenForPet(petId);
  if (existing) return existing;
  // NFC is public-facing, but it must still be unguessable. Do not encode petId in a
  // physical-card token: public discovery belongs to the resolved card, not the key.
  const token = nanoid(24);
  const { rows } = await sql`
    INSERT INTO nfc_tokens (token, pet_id, owner_id, status, token_type)
    VALUES (${token}, ${petId}, ${ownerId}::uuid, 'active', 'pet_tag')
    ON CONFLICT (token) DO NOTHING
    RETURNING *
  `;
  return rows[0] || getNfcTokenForPet(petId);
}

export async function saveNfcUrlLink(token, urlLink, envVersion) {
  const { rows } = await sql`
    UPDATE nfc_tokens
    SET url_link = ${urlLink}, url_link_generated_at = now(), url_link_env_version = ${envVersion || null}
    WHERE token = ${token} AND status = 'active'
    RETURNING *
  `;
  return rows[0] || null;
}

export async function revokeNfcToken(token, ownerId) {
  const { rows } = await sql`
    UPDATE nfc_tokens
    SET status = 'revoked'
    WHERE token = ${token} AND owner_id = ${ownerId}::uuid AND status = 'active'
    RETURNING *
  `;
  return rows[0] || null;
}

/** Active NFC token per pet id (first token wins if multiple). */
export async function getNfcTokensForPets(petIds) {
  if (!petIds?.length) return {};
  // pets.id / nfc_tokens.pet_id 都是 TEXT（id 形如 pet_xxx，非 UUID）。
  // 此前误写 ::uuid[] → Postgres 抛 invalid input syntax for type uuid → /api/me 在「有真实宠物」时 500，
  // 真实宠物加载不出来（前端 getMe 失败回退）。B3 修复：改回 ::text[]（与 owner_id::uuid 单值不同，这里是 TEXT 数组）。
  const { rows } = await sql`
    SELECT pet_id, token FROM nfc_tokens
    WHERE pet_id = ANY(${petIds}::text[]) AND status = 'active'
    ORDER BY created_at ASC
  `;
  const map = {};
  for (const row of rows) {
    if (!map[row.pet_id]) map[row.pet_id] = row.token;
  }
  return map;
}

export async function deletePetForOwner(petId, ownerId) {
  const pet = await getPetById(petId);
  if (!pet) return { ok: false, reason: 'not_found' };
  if (pet.ownerId !== ownerId) return { ok: false, reason: 'forbidden' };
  // A pet with a live permanent handoff must be resolved explicitly instead of
  // disappearing for the receiving family during a cooling-off period.
  try {
    const { rows } = await sql`
      SELECT id FROM pet_transfers
      WHERE pet_id = ${petId} AND status = ANY(${['invited', 'accepted', 'cooling_off']}::text[])
      LIMIT 1
    `;
    if (rows.length) return { ok: false, reason: 'transfer_pending' };
  } catch (e) { /* ensureReady creates the table before normal API requests. */ }
  // 🔴 2026-09-19 visitor-1：删宠物之前，先把绑在它身上的身份牌退回「未绑定」（和手动解绑同一个意思：
  //   last_owner_id 记下原主人，只有他能再绑）。以前这里直接 DELETE，pet_tags.pet_id 的外键是
  //   ON DELETE SET NULL → 牌停在 status='bound' 却什么都没绑：主人页面没有解绑按钮、扫牌打不开、
  //   bindTag 只收 unbound 也绑不了别的（注销那条路 api/account/index.js 早就专门处理过，这条漏了）。
  //   顺序不能反：先 DELETE 的话外键已经把 pet_id 清空，WHERE pet_id= 就匹配不上了。
  //   分两句、不做事务：UPDATE 成了而 DELETE 失败，牌只是回到未绑、主人还能重绑，可以接受。
  //   已经变成废牌的旧数据不跑改库脚本，由 lib/pet-tag.js 的 releaseOrphanTags 在扫牌 / 看列表时自愈。
  //   这一步失败也不拦删除：万一漏了，同一套自愈逻辑会在下次扫牌 / 打开「身份牌」页时把牌救回来。
  try {
    await sql`
      UPDATE pet_tags
      SET status = 'unbound', pet_id = NULL, owner_id = NULL,
          last_owner_id = ${ownerId}::uuid, unbound_at = now()
      WHERE pet_id = ${petId} AND status = 'bound' AND owner_id = ${ownerId}::uuid
    `;
  } catch (e) { console.warn('[deletePetForOwner] release tags failed', e && e.message); }
  await sql`DELETE FROM pets WHERE id = ${petId} AND owner_id = ${ownerId}::uuid`;
  return { ok: true };
}

// ── 空白牌逻辑已迁出 ──────────────────────────────────────────────────
// mintBlankTokens / bindBlankTokenToPet 已被 lib/pet-tag.js 的独立 pet_tags 表取代。
// 原因：金属身份牌要求「批量预产 + 主人自助绑定/解绑/挂失」，而这里的 blank token 与
//   主人自己买的 NFC 分享名片卡共用 nfc_tokens 表和 token_type='pet_tag'——
//   给牌加约束或改挂失行为会直接波及已有用户的名片卡。分表后彻底互不影响。
// ⚠️ 本文件的 nfc_tokens 相关函数此后【只服务于 NFC 分享名片卡】，勿再挪作他用。
