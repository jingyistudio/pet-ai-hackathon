//
// 牌是【长期身份入口】：每个牌一个 tag_id + 独立公开二维码，可提前量产、不预先对应宠物。
// 主人先领取宠物，再扫牌、在自己的宠物里选一只绑定；之后可解绑 / 挂失 / 绑新牌。
//
// 与领取卡（lib/claim-card.js）是两套完全独立的凭据：不同表、不同端点、不同页面。
// 也与「主人自己买的 NFC 分享名片卡」（nfc_tokens）无关 —— 那条不动，避免波及已有用户。
//
// ⚠️ 本仓没有事务：凡多表原子写入一律单条 CTE；凡不变量一律下沉进 SQL 的 WHERE。
import { sql } from './db.js';
import { GIFT_SKILL_CLIPS } from './skill-gate.js';
import { nanoid } from 'nanoid';

export const UNBOUND = 'unbound';
export const BOUND = 'bound';
export const LOST = 'lost';

// ── 制牌 ────────────────────────────────────────────────────────────────
// 批量预生成 N 个牌。牌公开可扫，tag_id 必须不可枚举（nanoid(24)≈143 位）。
export async function mintTags(n, { batch = null } = {}) {
  const count = Math.max(1, Math.min(500, Number(n) || 0));
  const out = [];
  for (let i = 0; i < count; i++) {
    const tagId = nanoid(24);
    const { rows } = await sql`
      INSERT INTO pet_tags (tag_id, status, batch)
      VALUES (${tagId}, ${UNBOUND}, ${batch})
      ON CONFLICT (tag_id) DO NOTHING
      RETURNING tag_id
    `;
    if (rows[0]) out.push(rows[0].tag_id);
  }
  return out;
}

export async function getTag(tagId) {
  const { rows } = await sql`SELECT * FROM pet_tags WHERE tag_id = ${tagId} LIMIT 1`;
  return rows[0] || null;
}

// ── 废牌自愈（2026-09-19 visitor-1）────────────────────────────────────
// 「绑着」却没有宠物的牌 = 宠物被删时外键把 pet_id 置空、状态却还停在 bound（lib/pets.js
// deletePetForOwner 此前漏了解绑）。这种牌主人解不了、别人扫开是 404、bindTag 也不收。
// 删宠物那条路已经改成先解绑；已经坏掉的存量不跑一次性改库脚本，就在这里——扫到它、
// 或主人打开「身份牌」列表时——当场退回「未绑定」，和手动解绑同一个意思：
//   last_owner_id 记下原主人（COALESCE：万一 owner_id 也空了就保留原值），只有他能再绑。
// 只动 status=bound 且 pet_id 为空的行，正常绑定 / 未绑 / 已挂失的牌一个都碰不到；重复执行无副作用。
export async function releaseOrphanTags({ tagId = null, ownerId = null } = {}) {
  if (!tagId && !ownerId) return 0;
  const { rows } = tagId
    ? await sql`
        UPDATE pet_tags
        SET status = ${UNBOUND}, last_owner_id = COALESCE(owner_id, last_owner_id),
            owner_id = NULL, unbound_at = now()
        WHERE tag_id = ${tagId} AND status = ${BOUND} AND pet_id IS NULL
        RETURNING tag_id
      `
    : await sql`
        UPDATE pet_tags
        SET status = ${UNBOUND}, last_owner_id = COALESCE(owner_id, last_owner_id),
            owner_id = NULL, unbound_at = now()
        WHERE owner_id = ${ownerId}::uuid AND status = ${BOUND} AND pet_id IS NULL
        RETURNING tag_id
      `;
  return rows.length;
}

// 扫码解析：按状态返回。
// 🔒 未绑定的牌【绝不返回任何宠物信息】；已挂失只回一个停用标记，宠物名/照片/主人一概不给。
export async function resolveTag(tagId, viewerId) {
  let row = await getTag(tagId);
  if (!row) return { state: 'not_found' };
  // 废牌（绑着已删掉的宠物）→ 先自愈成「未绑定」再往下走，原主人扫到就能直接选一只重绑。
  //   自愈写失败也照「未绑定」回答（原主人 = owner_id），不把人卡在「这张主页没能打开」。
  if (row.status === BOUND && !row.pet_id) {
    try { await releaseOrphanTags({ tagId }); } catch (e) { /* 下次扫 / 看列表再试 */ }
    row = { ...row, status: UNBOUND, last_owner_id: row.owner_id || row.last_owner_id || null };
  }
  if (row.status === LOST) return { state: 'lost' };           // 「该身份牌已停用」
  if (row.status === UNBOUND) {
    return {
      state: 'unbound',
      // 曾被解绑过的牌只有原主人能再绑（牌在主人手上才需要解绑，
      // 这样即使被人捡到也无法被他人占用）
      bindableBy: row.last_owner_id || null,
      canBind: !row.last_owner_id || (!!viewerId && row.last_owner_id === viewerId),
    };
  }
  return { state: 'bound', petId: row.pet_id, isOwner: !!viewerId && row.owner_id === viewerId };
}

// ── 绑定 ────────────────────────────────────────────────────────────────
// 把牌绑到调用者【自己的】宠物上。
// 🔴 所有不变量都下沉进 SQL，不靠调用方先判断（本仓没有事务，「先读再判」并发下会一起穿过）：
//   · 牌必须是 unbound（已绑/已挂失都改不动）
//   · 曾解绑过的牌只有原主人能再绑（last_owner_id 为空 = 出厂新牌，谁都能绑）
//   · 宠物必须【属于调用者且已被领取】—— EXISTS 子句挡住"绑别人的宠物"和
//     "绑还没被领走的待认领宠物"。端点层另有一道友好报错，这里是结构性兜底。
// 并发下先到先得，第二个人拿到零行。
export async function bindTag(tagId, petId, userId) {
  // 废牌先退回未绑定（2026-09-19 visitor-1）：否则 resolveTag 自愈写失败的那一次，下面 status=unbound 的守卫永远过不去。
  try { await releaseOrphanTags({ tagId }); } catch (e) { /* 失败就按原状态走，WHERE 守卫兜底 */ }
  const { rows } = await sql`
    UPDATE pet_tags
    SET pet_id = ${petId}, owner_id = ${userId}::uuid, status = ${BOUND},
        bound_at = now(), unbound_at = NULL
    WHERE tag_id = ${tagId} AND status = ${UNBOUND}
      AND (last_owner_id IS NULL OR last_owner_id = ${userId}::uuid)
      AND EXISTS (
        SELECT 1 FROM pets p
        WHERE p.id = ${petId} AND p.owner_id = ${userId}::uuid AND p.status = 'ready'
      )
    RETURNING tag_id, pet_id
  `;
  if (rows[0]) { try { await claimTagGift(tagId, petId); } catch (e) { /* 记不上不影响绑牌 */ } }
  return rows[0] || null;
}

// 挂牌送的那份（1 段呼吸 + 动作）记给这只（排 bug 3-5 / 6-4 · 2026-10-13）：这块牌没送过、这只也没领过才记；一条语句两边一起写。
//   记上了 → 回 true（这只从此 giftClaimed，见 lib/pets.js）；牌已经送给过别的只 / 这只领过别的牌的 → false，不送。
//   送几段动作当场记进 skill_free_n（2026-10-19 起新领的 2 段，lib/skill-gate.js GIFT_SKILL_CLIPS；之前领的补记成 3，见 lib/db.js）。
export async function claimTagGift(tagId, petId) {
  if (!tagId || !petId) return false;
  const { rows } = await sql`
    WITH g AS (
      UPDATE pet_tags SET gift_pet_id = ${petId}
      WHERE tag_id = ${tagId} AND gift_pet_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM pets WHERE id = ${petId} AND gift_tag_id IS NOT NULL)
      RETURNING tag_id
    )
    UPDATE pets p SET gift_tag_id = g.tag_id, skill_free_n = ${GIFT_SKILL_CLIPS} FROM g
    WHERE p.id = ${petId} AND p.gift_tag_id IS NULL
    RETURNING p.id
  `;
  return rows.length > 0;
}

// 解绑：牌回到未绑定，保留 last_owner_id 以便只有原主人能再绑。
export async function unbindTag(tagId, userId) {
  const { rows } = await sql`
    UPDATE pet_tags
    SET status = ${UNBOUND}, pet_id = NULL, owner_id = NULL,
        last_owner_id = ${userId}::uuid, unbound_at = now()
    WHERE tag_id = ${tagId} AND status = ${BOUND} AND owner_id = ${userId}::uuid
    RETURNING tag_id
  `;
  return !!rows[0];
}

//   病根有两层：① 新牌谁扫到都能绑，claim 页以前点一下宝贝就直接绑上（店员拿自己微信试扫就绑走了）；
//   ② 就算找到那个人、让他解绑，unbindTag 也会把他记成 last_owner_id → 之后只有他能再绑，买家照样绑不上
//      （这是防「捡到的人占用」的设计，误绑时反过来把牌卡死）。
//   所以补两条出口，都是把牌退回【出厂新牌】（四个归属字段全空，谁扫到都能绑）：
//     · releaseTag：绑的人自己说「这块牌不是我的，还回去」（身份牌页的「解绑」里多一个选项）。
//       不按天数自动放：真主人解开想换一只绑的时候，牌不能从他列表里消失、也不能少了防捡到的那层保护。
//     · adminResetTag：管理员拿着牌（或牌的照片）在管理员页扫一下，重置成新牌；每次留一条 tag_admin_reset 事件，
//       原来绑给谁、哪只都记着，重置错了查得到。已挂失的也能重置（牌已经回到我们手上才会去扫它）。

// 从扫码结果 / 粘贴的文字里把 tag_id 抠出来：方码短链 …/t/<id>、小程序码 path 里的 scene / token、或者就是 id 本身。
export function parseTagInput(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  let m = /\/t\/([A-Za-z0-9_-]{10,64})(?:[/?#]|$)/.exec(s);
  if (m) return m[1];
  m = /[?&](?:scene|token)=([^&#]+)/.exec(s);
  if (m) {
    let v = m[1];
    try { v = decodeURIComponent(v); } catch (e) { /* 原样用 */ }
    if (/^[A-Za-z0-9_-]{10,64}$/.test(v)) return v;
  }
  return /^[A-Za-z0-9_-]{10,64}$/.test(s) ? s : '';
}

export async function releaseTag(tagId, userId) {
  const { rows } = await sql`
    UPDATE pet_tags
    SET status = ${UNBOUND}, pet_id = NULL, owner_id = NULL, last_owner_id = NULL, unbound_at = now()
    WHERE tag_id = ${tagId} AND status <> ${LOST}
      AND (owner_id = ${userId}::uuid OR (status = ${UNBOUND} AND last_owner_id = ${userId}::uuid))
    RETURNING tag_id
  `;
  return !!rows[0];
}

// 管理员看一块牌：状态 + 绑给了哪只 + 绑的那个账号大概什么样（建号日期、名下几只）——够判断是不是误绑，不给任何联系方式。
export async function inspectTag(tagId) {
  const { rows } = await sql`
    SELECT t.tag_id, t.status, t.pet_id, t.batch, t.bound_at, t.unbound_at, t.lost_at, t.created_at,
           (t.last_owner_id IS NOT NULL) AS locked,
           p.name AS pet_name, p.image_url AS pet_image, p.species AS pet_species,
           u.created_at AS holder_since,
           (SELECT count(*)::int FROM pets x WHERE x.owner_id = COALESCE(t.owner_id, t.last_owner_id)) AS holder_pets
    FROM pet_tags t
    LEFT JOIN pets p ON p.id = t.pet_id
    LEFT JOIN users u ON u.id = COALESCE(t.owner_id, t.last_owner_id)
    WHERE t.tag_id = ${tagId}
    LIMIT 1
  `;
  return rows[0] || null;
}

// 管理员重置成出厂新牌。单条语句：子查询读到的是改之前的样子，RETURNING 把原来的归属一并带回来记账。
export async function adminResetTag(tagId) {
  const { rows } = await sql`
    UPDATE pet_tags t
    SET status = ${UNBOUND}, pet_id = NULL, owner_id = NULL, last_owner_id = NULL,
        unbound_at = now(), lost_at = NULL
    FROM (SELECT tag_id, status, pet_id, owner_id, last_owner_id FROM pet_tags WHERE tag_id = ${tagId}) old
    WHERE t.tag_id = old.tag_id
    RETURNING old.status AS prev_status, old.pet_id AS prev_pet_id,
              old.owner_id AS prev_owner_id, old.last_owner_id AS prev_last_owner_id
  `;
  const prev = rows[0];
  if (!prev) return null;
  try {
    await sql`INSERT INTO events (event_name, pet_id, source, payload)
      VALUES ('tag_admin_reset', ${prev.prev_pet_id}, 'admin', ${JSON.stringify({
        tagId, prevStatus: prev.prev_status, prevPetId: prev.prev_pet_id,
        prevOwnerId: prev.prev_owner_id, prevLastOwnerId: prev.prev_last_owner_id,
      })}::jsonb)`;
  } catch (e) { /* 记账失败不影响已经重置好的牌；日志里还有这一次请求 */ }
  return prev;
}

// 挂失：终态、不可逆。牌丢了/被偷 → 立刻停用，扫码只显示「该身份牌已停用」。
// 允许从 bound 或 unbound 挂失（解绑后才发现牌丢了也要能挂）。
export async function reportTagLost(tagId, userId) {
  const { rows } = await sql`
    UPDATE pet_tags
    SET status = ${LOST}, pet_id = NULL, owner_id = NULL,
        -- 🔴 必须把 owner_id 挪进 last_owner_id 再清空（2026-08-04 修）：
        --   listTagsForOwner 查的是 owner_id OR last_owner_id，两个都空 = 这块牌从主人自己的
        --   列表里彻底消失。于是「直接挂失一块正绑着的牌」之后，主人再也看不到自己挂失过它
        --   ——而挂失是终态、不可逆，恰恰最需要留下可查的记录。
        --   （unbindTag 一直是对的，这里漏了同一步；做主人侧「身份牌」页时才暴露出来。）
        --   COALESCE 而不是直接写 userId：牌可能是解绑态被挂失的，那时 owner_id 已为空、
        --   last_owner_id 才是真主人，不能被覆盖掉。
        last_owner_id = COALESCE(owner_id, last_owner_id),
        lost_at = now()
    WHERE tag_id = ${tagId} AND status <> ${LOST}
      AND (owner_id = ${userId}::uuid OR last_owner_id = ${userId}::uuid)
    RETURNING tag_id
  `;
  return !!rows[0];
}

// 某只宠物身上现在挂着哪些牌（主人端"我的身份牌"列表用）
export async function listTagsForPet(petId) {
  const { rows } = await sql`
    SELECT tag_id, status, bound_at FROM pet_tags
    WHERE pet_id = ${petId} AND status = ${BOUND} ORDER BY bound_at DESC
  `;
  return rows;
}

// 该用户名下所有牌（含已解绑/已挂失，供主人自查）
export async function listTagsForOwner(userId) {
  // 主人打开「身份牌」页时顺手把他名下的废牌退回未绑定（2026-09-19 visitor-1），列表里就是能再绑的牌，而不是一行解不开的「还没绑给谁」。
  try { await releaseOrphanTags({ ownerId: userId }); } catch (e) { /* 列表照常出，前端也认得废牌 */ }
  const { rows } = await sql`
    SELECT tag_id, status, pet_id, bound_at, unbound_at, lost_at FROM pet_tags
    WHERE owner_id = ${userId}::uuid OR last_owner_id = ${userId}::uuid
    ORDER BY COALESCE(bound_at, unbound_at, lost_at, created_at) DESC
  `;
  return rows;
}

export async function listTagBatch(batch) {
  const { rows } = await sql`
    SELECT tag_id, status, pet_id, bound_at, lost_at, created_at
    FROM pet_tags WHERE batch = ${batch} ORDER BY created_at ASC
  `;
  return rows;
}
