//   主人在「我的」页和做卡页看得到，几个拿着同一张卡的朋友互相也看得到。
//   接口在 api/pet/care-note.js；「今天记了几笔」给 api/me；最近几条给照护卡本身（api/pet/boarding.js）和卡上的小助手。
//
// 🔒 红线（方案 CARE_SHARING_PLAN §10.1「红线改写」+ §12）：
//   · 帮养的人只能往这张表【追加】，改不了主人任何档案；主人可以隐藏某一条；卡一失效就不能再追加（接口层实时判活）。
//   · 【不存记录人的微信身份】：openid 只在请求当下给内容安全用一下，这张表里没有这一列。称呼是对方自己点的。
//   · owner_id＝写的那一刻这张卡的主人（快照）：交给新主人以后，新主人看不到上一任主人托朋友记的这些；
//     主人注销账号、宠物删掉，都跟着一起删（ON DELETE CASCADE）。
//   · 记录只报事实（吃没吃、便便怎么样），不做任何健康判断——小助手读它时也照这条（见 boarding-assistant 的规则）。
//
// 懒建表：不动 lib/init.js / lib/db.js（同 lib/feedback.js：缓存 promise，只有失败才清，并发进来不会各跑一遍 DDL）。
import { sql } from './db.js';
import { cstDayStartIso } from './social-notify.js';

//   ⚠️ 前端 miniprogram/utils/care-note.js 有一份逐字相同的，改这里要一起改（scripts/test-care-note.mjs 会对一遍）。
export const ITEM_CHOICES = {
  ate: ['all', 'some', 'none'],
  poop: ['normal', 'soft', 'none'],
  mood: ['good', 'meh', 'low'],
};
export const ITEM_FLAGS = ['walked', 'med'];
export const ITEM_ORDER = ['ate', 'poop', 'walked', 'med', 'mood'];
export const ITEM_LABELS = {
  ate: { all: '吃完了', some: '吃了一些', none: '没怎么吃' },
  poop: { normal: '便便正常', soft: '便便偏软', none: '还没便便' },
  walked: '遛过了',
  med: '喂过药了',
  mood: { good: '精神很好', meh: '精神一般', low: '没什么精神' },
};
export const LABEL_PRESETS = ['朋友', '家人', '邻居', '寄养店'];
export const MAX_TEXT = 60;
export const MAX_LABEL = 6;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let tableReady = null;
export async function ensureCareNotesTable() {
  if (!tableReady) {
    tableReady = (async () => {
      await sql.query(`
        CREATE TABLE IF NOT EXISTS care_notes (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
          owner_id UUID REFERENCES users(id) ON DELETE CASCADE,
          token_key TEXT,
          author_kind TEXT NOT NULL DEFAULT 'sitter',
          author_label TEXT NOT NULL DEFAULT '',
          items JSONB NOT NULL DEFAULT '{}'::jsonb,
          text TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          hidden_at TIMESTAMPTZ
        )
      `);
      // 翻页 / 卡上最近几条都按 (created_at, id) 走：只比 created_at 会在同一时刻落库的几条上漏行（见 lib/feedback.js）。
      await sql.query('CREATE INDEX IF NOT EXISTS idx_care_notes_pet ON care_notes(pet_id, created_at DESC, id DESC)');
      await sql.query('CREATE INDEX IF NOT EXISTS idx_care_notes_owner ON care_notes(owner_id, created_at DESC)');
    })().catch((err) => {
      tableReady = null;
      throw err;
    });
  }
  return tableReady;
}

// 只认白名单里的键和值；别的一律丢掉（不报错——朋友已经点完了，为一个不认识的值整条拒掉最亏）。
export function cleanItems(raw) {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = {};
  for (const k of Object.keys(ITEM_CHOICES)) {
    const v = typeof o[k] === 'string' ? o[k].trim() : '';
    if (ITEM_CHOICES[k].includes(v)) out[k] = v;
  }
  for (const k of ITEM_FLAGS) if (o[k] === true) out[k] = true;
  return out;
}

// 一行字：换行 / 连续空白压成一个空格，按「字」截断（Array.from 按码点切，不会把一个 emoji 切成两半）。
export function cleanLine(v, max) {
  return Array.from(String(v == null ? '' : v).replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}

export function itemsText(items) {
  const it = (items && typeof items === 'object') ? items : {};
  return ITEM_ORDER.map((k) => {
    const lab = ITEM_LABELS[k];
    if (typeof lab === 'string') return it[k] === true ? lab : '';
    return lab[it[k]] || '';
  }).filter(Boolean).join(' · ');
}

function parseItems(v) {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v || '{}') || {}; } catch (e) { return {}; }
}

function shape(r, withHidden) {
  const items = parseItems(r.items);
  const out = {
    id: r.id,
    items,
    itemsText: itemsText(items),
    text: r.text || '',
    label: r.author_label || '',
    at: new Date(r.created_at).toISOString(),
  };
  if (withHidden) out.hidden = !!r.hidden_at;
  return out;
}

// 北京时间「M月D日 HH:MM」（给小助手读的那几行用；界面上的时间前端自己按手机时区显示）。
function cnClock(at) {
  const t = new Date(new Date(at).getTime() + 8 * 3600 * 1000);
  const p = (n) => (n < 10 ? '0' + n : String(n));
  return `${t.getUTCMonth() + 1}月${t.getUTCDate()}日 ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`;
}

export function noteLine(n) {
  const body = [n.itemsText, n.text ? `「${n.text}」` : ''].filter(Boolean).join(' · ');
  return `- ${cnClock(n.at)} ${n.label || '朋友'}记：${body || '（只留了称呼）'}`;
}

export async function addCareNote({ petId, ownerId, tokenKey, items, text, label }) {
  await ensureCareNotesTable();
  const { rows } = await sql`
    INSERT INTO care_notes (pet_id, owner_id, token_key, author_label, items, text)
    VALUES (${petId}, ${ownerId}::uuid, ${tokenKey || null}, ${label || ''}, ${JSON.stringify(items || {})}::jsonb, ${text || ''})
    RETURNING id, items, text, author_label, created_at, hidden_at
  `;
  return shape(rows[0]);
}

// 照护卡上「这几天的照看记录」：这张卡生效以来（since＝卡的创建时间）、这位主人名下、没被隐藏的。
//   拿着同一张卡的几个朋友互相看得到；卡换新以后，新卡只看得到新卡生效以来的。
export async function listForCard({ petId, ownerId, since, limit = 20 }) {
  if (!petId || !ownerId) return [];
  await ensureCareNotesTable();
  const n = Math.max(1, Math.min(50, Number(limit) || 20));
  const from = since && !Number.isNaN(new Date(since).getTime()) ? new Date(since).toISOString() : '1970-01-01T00:00:00Z';
  const { rows } = await sql`
    SELECT id, items, text, author_label, created_at, hidden_at FROM care_notes
    WHERE pet_id = ${petId} AND owner_id = ${ownerId}::uuid AND hidden_at IS NULL
      AND created_at >= ${from}::timestamptz
    ORDER BY created_at DESC, id DESC
    LIMIT ${n}
  `;
  return rows.map((r) => shape(r));
}

// 主人看全部（含已隐藏的，带 hidden 标记，好让主人恢复）。游标＝后端发回去的 `时间|id`，前端原样带回。
function parseCursor(before) {
  if (!before) return null;
  const raw = String(before);
  const i = raw.lastIndexOf('|');
  if (i <= 0) return null;
  const t = new Date(raw.slice(0, i));
  const id = raw.slice(i + 1);
  if (Number.isNaN(t.getTime()) || !UUID_RE.test(id)) return null;
  return { iso: t.toISOString(), id };
}
const makeCursor = (r) => new Date(r.created_at).toISOString() + '|' + r.id;

// visibleOnly：家人一起养（2026-09-30 · 2c）——家人也看得到朋友记的，但主人隐藏掉的那几条不给家人看。
export async function listForOwner({ petId, ownerId, before, limit = 30, visibleOnly = false }) {
  await ensureCareNotesTable();
  const n = Math.max(1, Math.min(50, Number(limit) || 30));
  const cur = parseCursor(before);
  const params = [petId, ownerId];
  let where = 'pet_id = $1 AND owner_id = $2::uuid' + (visibleOnly ? ' AND hidden_at IS NULL' : '');
  if (cur) {
    params.push(cur.iso, cur.id);
    where += ' AND (created_at, id) < ($3::timestamptz, $4::uuid)';
  }
  params.push(n + 1);
  const { rows } = await sql.query(`
    SELECT id, items, text, author_label, created_at, hidden_at FROM care_notes
    WHERE ${where}
    ORDER BY created_at DESC, id DESC
    LIMIT $${params.length}
  `, params);
  const hasMore = rows.length > n;
  const page = hasMore ? rows.slice(0, n) : rows;
  return { items: page.map((r) => shape(r, true)), nextBefore: hasMore ? makeCursor(page[page.length - 1]) : null };
}

// 主人隐藏 / 恢复一条。不是这位主人名下的 → 返回 null（接口回 404，不透露那条存不存在）。
export async function setCareNoteHidden({ petId, ownerId, id, hidden }) {
  if (!UUID_RE.test(String(id || ''))) return null;
  await ensureCareNotesTable();
  const { rows } = await sql`
    UPDATE care_notes SET hidden_at = ${hidden ? new Date().toISOString() : null}::timestamptz
    WHERE id = ${String(id)}::uuid AND pet_id = ${petId} AND owner_id = ${ownerId}::uuid
    RETURNING id, hidden_at
  `;
  return rows[0] ? { id: rows[0].id, hidden: !!rows[0].hidden_at } : null;
}

// 「我的」页「托人照看中」那一行：今天（北京时间）每只宠物被记了几笔。隐藏掉的不算。
export async function countTodayByPet(ownerId, petIds) {
  const ids = Array.from(new Set((petIds || []).map((x) => String(x || '')).filter(Boolean)));
  if (!ownerId || !ids.length) return {};
  await ensureCareNotesTable();
  const { rows } = await sql`
    SELECT pet_id, count(*)::int AS n FROM care_notes
    WHERE owner_id = ${ownerId}::uuid AND pet_id = ANY(${ids}::text[]) AND hidden_at IS NULL
      AND created_at >= ${cstDayStartIso()}::timestamptz
    GROUP BY pet_id
  `;
  const out = {};
  for (const r of rows) out[r.pet_id] = Number(r.n) || 0;
  return out;
}

export default {
  ITEM_CHOICES, ITEM_FLAGS, ITEM_ORDER, ITEM_LABELS, LABEL_PRESETS, MAX_TEXT, MAX_LABEL,
  ensureCareNotesTable, cleanItems, cleanLine, itemsText, noteLine,
  addCareNote, listForCard, listForOwner, setCareNoteHidden, countTodayByPet,
};
