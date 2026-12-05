// lib/pet-provision.js — 商家交宠·【录入侧】数据逻辑。
//
// 职责：建一只【还没有主人】的宠物（草稿）、改资料、出图额度闸门、丢弃。
//   领取卡（发码/换码/作废/校验领取）在 lib/claim-card.js；
//   金属身份牌（制牌/绑定/解绑/挂失）在 lib/pet-tag.js。三者互不共用表与端点。
//
// ⚠️ 本仓【没有事务】(lib/db.js: 每条 SQL 各走各的连接)。凡「必须一起成功」的多表写入，
//    唯一正确写法是单条 data-modifying CTE —— 全仓先例见 lib/pet-transfer.js completeTransfer。
import { sql } from './db.js';
import { nanoid } from 'nanoid';

export const PROVISIONED = 'provisioned';

const MAX_GEN_PER_PET = 3;          // 每只最多重生成几次形象（成本闸门）

// ── 录入 ────────────────────────────────────────────────────────────────
// 建一只【还没有主人】的宠物。刻意不复用 api/pets/index.js：那条路把 owner 死绑调用者、
// 还带 MAX_PETS=12 上限（对商家录入无意义）。
export async function createProvisionedPet(fields, provision) {
  const petId = 'pet_' + nanoid(10);
  const { rows } = await sql`
    INSERT INTO pets (
      id, owner_id, name, species, age, breed, color, mood, mood_emoji,
      persona_type, persona_name, persona_emoji, persona_tagline, persona_match, persona_stars,
      tags, declaration, profile, image_url, status, provision
    ) VALUES (
      ${petId}, NULL, ${fields.name}, ${fields.species}, ${fields.age || ''}, ${fields.breed || ''},
      ${fields.color || ''}, ${fields.mood || '开心'}, ${fields.moodEmoji || '😊'},
      ${fields.personaType}, ${fields.personaName}, ${fields.personaEmoji},
      ${fields.personaTagline || ''}, ${fields.personaMatch || ''}, ${fields.personaStars || 5},
      ${JSON.stringify(fields.tags || [])}::jsonb, ${fields.declaration || ''},
      ${JSON.stringify(fields.profile || {})}::jsonb, ${fields.imageUrl || null},
      ${PROVISIONED}, ${JSON.stringify(provision || {})}::jsonb
    )
    RETURNING *
  `;
  return rows[0] || null;
}

// 读一只预置宠物的原始行（含 provision —— rowToPet 刻意不映射它，所以这里直接取行）。
// 管理员替还没被领走的宠物做会动（2026-11-06 · api/genai/video.js / skill.js 的 provisionAdmin 例外）：每派出去一单记一条，
//   user_id＝管理员本人。宠物这时还没主人，skill_clip_made 记不到人，就靠这一条查「是谁、哪天、做了哪一单」。记不上不影响出片。
export async function logAdminProvisionAnim({ petId, userId, kind, taskId, skills }) {
  try {
    await sql`INSERT INTO events (event_name, pet_id, user_id, source, payload)
      VALUES ('anim_admin_provision', ${petId}, ${userId}::uuid, 'admin_provision', ${JSON.stringify({ kind, taskId, skills: skills || [] })}::jsonb)`;
  } catch (e) { /* noop */ }
}

export async function getProvisionedPet(petId) {
  const { rows } = await sql`
    SELECT * FROM pets WHERE id = ${petId} AND status = ${PROVISIONED} LIMIT 1
  `;
  return rows[0] || null;
}

// 改资料（印卡前反悔 / 印卡后发现错字都走这里）。只允许改预置态的宠物。
export async function updateProvisionedPet(petId, fields) {
  const { rows } = await sql`
    UPDATE pets SET
      name = COALESCE(${fields.name ?? null}, name),
      species = COALESCE(${fields.species ?? null}, species),
      age = COALESCE(${fields.age ?? null}, age),
      breed = COALESCE(${fields.breed ?? null}, breed),
      color = COALESCE(${fields.color ?? null}, color),
      persona_type = COALESCE(${fields.personaType ?? null}, persona_type),
      persona_name = COALESCE(${fields.personaName ?? null}, persona_name),
      persona_emoji = COALESCE(${fields.personaEmoji ?? null}, persona_emoji),
      persona_tagline = COALESCE(${fields.personaTagline ?? null}, persona_tagline),
      persona_match = COALESCE(${fields.personaMatch ?? null}, persona_match),
      tags = COALESCE(${fields.tags ? JSON.stringify(fields.tags) : null}::jsonb, tags),
      declaration = COALESCE(${fields.declaration ?? null}, declaration),
      profile = COALESCE(${fields.profile ? JSON.stringify(fields.profile) : null}::jsonb, profile),
      image_url = COALESCE(${fields.imageUrl ?? null}, image_url),
      updated_at = now()
    WHERE id = ${petId} AND status = ${PROVISIONED}
    RETURNING *
  `;
  return rows[0] || null;
}

// 合并写 provision JSONB 的某几个键（出图状态 / 确认签字 / 出卡时间等）。
export async function mergeProvision(petId, patch) {
  const { rows } = await sql`
    UPDATE pets SET provision = COALESCE(provision, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb,
                    updated_at = now()
    WHERE id = ${petId} AND status = ${PROVISIONED}
    RETURNING *
  `;
  return rows[0] || null;
}

// 原子占用一次出图额度：超过上限就返回 null（不靠先读后写，避免连点重复烧钱）。
export async function claimGenSlot(petId) {
  const { rows } = await sql`
    UPDATE pets
    SET provision = jsonb_set(
          COALESCE(provision, '{}'::jsonb), '{gen}',
          COALESCE(provision->'gen', '{}'::jsonb)
            || jsonb_build_object(
                 'status', 'running',
                 'count', COALESCE((provision->'gen'->>'count')::int, 0) + 1,
                 'error', NULL),
          true),
        updated_at = now()
    WHERE id = ${petId} AND status = ${PROVISIONED}
      AND COALESCE((provision->'gen'->>'count')::int, 0) < ${MAX_GEN_PER_PET}
    RETURNING provision
  `;
  return rows[0] || null;
}

// 出图收尾：只改 gen 里的状态字段，**绝不回写 count**。
// 🔴 曾经的写法是把 claimGenSlot 那一刻的快照整个 gen 写回去，而 jsonb `||` 是浅合并、
//    整块替换 —— 两次生成重叠时，先占到号的那个后返回，就会把 count 从 2 覆盖回 1，
//    闸门失效、能多烧真金白银的模型调用。这里改成在 SQL 里就地改字段。
export async function finishGen(petId, patch) {
  const { rows } = await sql`
    UPDATE pets
    SET provision = jsonb_set(
          COALESCE(provision, '{}'::jsonb), '{gen}',
          COALESCE(provision->'gen', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb,
          true),
        updated_at = now()
    WHERE id = ${petId} AND status = ${PROVISIONED}
    RETURNING provision
  `;
  return rows[0] || null;
}

// 出图真失败时把额度退回来（不然一只宠物连着 3 次模型超时就永久卡死，
// 只能整只删掉重录）。同时把状态标成 error 供录入台显示。
export async function refundGenSlot(petId, errMsg) {
  const { rows } = await sql`
    UPDATE pets
    SET provision = jsonb_set(
          COALESCE(provision, '{}'::jsonb), '{gen}',
          COALESCE(provision->'gen', '{}'::jsonb)
            || jsonb_build_object(
                 'status', 'error',
                 'count', GREATEST(COALESCE((provision->'gen'->>'count')::int, 1) - 1, 0),
                 'error', ${String(errMsg || '').slice(0, 200)}::text),
          true),
        updated_at = now()
    WHERE id = ${petId} AND status = ${PROVISIONED}
    RETURNING provision
  `;
  return rows[0] || null;
}

export async function discardProvisionedPet(petId) {
  // 只删预置态：绝不可能误删已被主人领走的宠物。nfc_tokens/media_assets 由外键 CASCADE 带走。
  const { rows } = await sql`
    DELETE FROM pets WHERE id = ${petId} AND status = ${PROVISIONED} RETURNING id
  `;
  return !!rows[0];
}

// ── 隐藏 / 恢复店名（2026-11-17 · 访客页那行「来自 ××」）───────────────────────
// 🔴 不限 status：要用在【已领走】的宠物上（getProvisionedPet / mergeProvision 都只认 provisioned，用不了）。
// 做法＝把 provision.merchant.name 原样挪进 provision.fromHidden = { name, at, by }，merchant 里不再有 name：
//   访客页（api/pet/public.js）和领走补发原始动态（lib/provision-origin.js）读的都是 merchant.name，
//   挪走之后两处一起读不到——不用改任何读的地方，也不会漏掉某个读取点。
//   恢复＝照留底放回 merchant.name，留底删掉。
// 改 + 记日志放在同一条 CTE 里（本仓没有事务）：改成了才记、记了就一定改成了。
// 日志 payload 只有 petId 和操作人尾号，不碰主人任何信息。
async function fromState(petId) {
  const { rows } = await sql`
    SELECT COALESCE(provision ? 'fromHidden', false) AS hidden,
           btrim(COALESCE(provision->'merchant'->>'name', '')) AS n
    FROM pets WHERE id = ${petId} LIMIT 1
  `;
  return rows[0] || null;
}

export async function hideFromName(petId, { by } = {}) {
  const who = String(by || 'staff');
  const at = new Date().toISOString();
  const { rows } = await sql`
    WITH u AS (
      UPDATE pets SET
        provision = provision || jsonb_build_object(
          'fromHidden', jsonb_build_object('name', provision->'merchant'->'name', 'at', ${at}::text, 'by', ${who}::text),
          'merchant', (provision->'merchant') - 'name'),
        updated_at = now()
      WHERE id = ${petId}
        AND NOT COALESCE(provision ? 'fromHidden', false)
        AND jsonb_typeof(provision->'merchant') = 'object'
        AND btrim(COALESCE(provision->'merchant'->>'name', '')) <> ''
      RETURNING id, provision->'fromHidden'->>'name' AS name
    ), l AS (
      INSERT INTO events (event_name, pet_id, source, payload)
      SELECT 'admin_from_hide', id, 'admin_provision', jsonb_build_object('petId', id, 'by', ${who}::text) FROM u
    )
    SELECT name FROM u
  `;
  if (rows[0]) return { ok: true, changed: true, name: rows[0].name };
  const s = await fromState(petId);
  if (!s) return { ok: false, reason: 'not_found' };
  if (s.hidden) return { ok: true, changed: false, reason: 'already_hidden' };
  return { ok: true, changed: false, reason: 'no_from_name' };
}

export async function restoreFromName(petId, { by } = {}) {
  const who = String(by || 'staff');
  const { rows } = await sql`
    WITH u AS (
      UPDATE pets SET
        provision = (provision - 'fromHidden') || jsonb_build_object(
          'merchant',
          (CASE WHEN jsonb_typeof(provision->'merchant') = 'object' THEN provision->'merchant' ELSE '{}'::jsonb END)
            || jsonb_build_object('name', provision->'fromHidden'->'name')),
        updated_at = now()
      WHERE id = ${petId} AND COALESCE(provision ? 'fromHidden', false)
      RETURNING id, provision->'merchant'->>'name' AS name
    ), l AS (
      INSERT INTO events (event_name, pet_id, source, payload)
      SELECT 'admin_from_restore', id, 'admin_provision', jsonb_build_object('petId', id, 'by', ${who}::text) FROM u
    )
    SELECT name FROM u
  `;
  if (rows[0]) return { ok: true, changed: true, name: rows[0].name };
  const s = await fromState(petId);
  if (!s) return { ok: false, reason: 'not_found' };
  return { ok: false, changed: false, reason: 'nothing_to_restore' };
}

// ── 领取卡已迁出 ───────────────────────────────────────────────────────
// 发码 / 换码 / 作废 / 解锁 / 校验领取 全部搬到 lib/claim-card.js（独立的 claim_codes 表）。
// 原因：新流程下所有领取卡印【同一个通用二维码】，卡上各印一个一次性领取码，
//   系统只能靠主人输入的码反查是哪张卡；旧实现把口令寄生在 nfc_tokens 行上、
//   靠二维码里的 token 定位，模型上已不成立。
// 且规格要求「领取卡与金属身份牌权限彻底分开」→ 两者各自独立建表，
//   越权在结构上不可能发生，不依赖任何一处 if 判断写对。
// 本文件此后只负责【录入侧】：建无主宠物、改资料、出图额度、丢弃。

// 单只的行（录入台轮询/详情用）。不限 status：宠物被领走后 status 会变 'ready'，
// 录入台仍要能显示「已认领」。领取码状态从独立的 claim_codes 表 LATERAL 取当前那一张。
export async function getProvisionRow(petId) {
  const { rows } = await sql`
    SELECT p.id AS pet_id, p.name, p.species, p.image_url, p.status, p.provision,
           c.status AS code_status, c.claimed_at, c.attempts, c.locked_until
    FROM pets p
    LEFT JOIN LATERAL (
      SELECT * FROM claim_codes c2 WHERE c2.pet_id = p.id
      ORDER BY (c2.status = 'claimed') DESC, (c2.status = 'active') DESC, c2.created_at DESC
      LIMIT 1
    ) c ON true
    WHERE p.id = ${petId}
    LIMIT 1
  `;
  return rows[0] || null;
}

export const LIMITS = { MAX_GEN_PER_PET };
