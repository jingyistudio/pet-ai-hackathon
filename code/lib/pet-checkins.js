//
//   谁做了谁点一下，显示「妈妈 08:12 喂了」，每天零点清空。主人可以在设置里选这只要哪几项，按物种给默认。
//   家人一打开就看到今天谁做了什么。多个家人同时点要安全。
//
// 存在 pet_checkins（lib/db.js）：一天＝上海时区日历日（social-notify cstDay），零点自然是新的一天，不用清表。
//   打卡改成记录——一天每件可以记好几条（喂饭一天两顿、遛弯早晚各一次）；点卡片＝记一次，再点不再是删。
//   · 防连点：同一个人同一件 60 秒内再来一条＝重复，回已有那条（checkIn 一条语句里判，见下）。
//   · 删：只能删自己今天记的那一条（removeEntry，按 entry id）。老体验版（1.3.0–1.3.2）的 op:'undo' 照旧＝删自己今天这件最新那条。
//   · 老字段 done / who / at / mine 留着（取最新那条），1.3.0–1.3.2 不会坏；新字段 count / entries。
//   · 最近 7 天（weekBoard）：只列事实，不算连续天数、不打分、不排谁做得多。
// 🔴 不存连续天数 / 分数 / 打卡率（lib/pet-profile.js 去数值化的规矩）；按天按人能数，是给我们看「一只几个人在记」的。
// 🔴 谁能看、谁能点：只有主人和这只的家人（api/pet/checkin.js 管门）；访客、帮忙照看的朋友都没有。

import { sql } from './db.js';
import { cstDay } from './social-notify.js';

// 打卡项（kind 是存库的值，别改；label / 句子改了只影响显示）。
export const CHECKIN_KINDS = {
  feed:   { label: '喂饭', done: '喂了饭', line: (who, pet) => `${who}给 ${pet} 喂了饭` },
  walk:   { label: '遛弯', done: '遛了弯', line: (who, pet) => `${who}带 ${pet} 遛了弯` },
  litter: { label: '铲屎', done: '铲了屎', line: (who, pet) => `${who}给 ${pet} 铲了屎` },
  med:    { label: '喂药', done: '喂了药', line: (who, pet) => `${who}给 ${pet} 喂了药` },
};
const ORDER = ['feed', 'walk', 'litter', 'med'];

// 按物种默认（主人没选过时用）。喂药放进默认，但只在「有在吃的药」时才出现（visibleKinds）。
export function defaultKinds(species) {
  const s = String(species || '').trim();
  if (s === 'dog') return ['feed', 'walk', 'med'];
  if (s === 'cat') return ['feed', 'litter', 'med'];
  return ['feed', 'med'];
}

export function cleanKinds(list) {
  if (!Array.isArray(list)) return null;
  const set = new Set(list.map((k) => String(k || '').trim()).filter((k) => CHECKIN_KINDS[k]));
  return ORDER.filter((k) => set.has(k));
}

function hasMeds(profile) {
  const meds = profile && profile.health && profile.health.medications;
  return Array.isArray(meds) && meds.some((m) => m && String(m.name || '').trim());
}

/** 这只今天要摆哪几格。petRow 要带 species / profile / checkin_kinds（pets 原始行）。 */
export function visibleKinds(petRow) {
  const chosen = cleanKinds(petRow && petRow.checkin_kinds);
  const kinds = chosen || defaultKinds(petRow && petRow.species);
  const meds = hasMeds(petRow && petRow.profile);
  return kinds.filter((k) => k !== 'med' || meds);
}

// 谁点的 → 给看的人怎么称呼：自己＝「你」；主人＝「主人」；家人＝主人给 TA 起的称呼（pet_members.label）。
function whoFor(byUser, viewerId, ownerId, labels) {
  if (!byUser) return '有人';
  if (viewerId && String(byUser) === String(viewerId)) return '你';
  if (ownerId && String(byUser) === String(ownerId)) return '主人';
  return labels[String(byUser)] || '家里人';
}

export async function memberLabels(petId) {
  const { rows } = await sql`SELECT user_id, label FROM pet_members WHERE pet_id = ${petId} AND status = 'active'`;
  const out = {};
  for (const r of rows) out[String(r.user_id)] = r.label || '家里人';
  return out;
}

const entryOf = (r, viewerId, ownerId, labels) => ({
  id: String(r.id),
  who: whoFor(r.by_user, viewerId, ownerId, labels),
  at: new Date(r.at).toISOString(),
  mine: !!(viewerId && String(r.by_user) === String(viewerId)),
});

/**
 * 今天这只的打卡格：[{ kind, label, count, entries:[{id,who,at,mine}]（最新的在前）, done, who, at, mine }]。
 *   done / who / at / mine＝最新那条（老体验版 1.3.0–1.3.2 只认这几个，别删）。
 */
export async function todayBoard(petRow, viewerId) {
  const petId = petRow.id;
  const day = cstDay();
  const kinds = visibleKinds(petRow);
  const [{ rows }, labels] = await Promise.all([
    sql`SELECT id, kind, by_user, at FROM pet_checkins WHERE pet_id = ${petId} AND day = ${day}::date ORDER BY at DESC, id DESC`,
    memberLabels(petId),
  ]);
  const byKind = {};
  for (const r of rows) (byKind[r.kind] = byKind[r.kind] || []).push(entryOf(r, viewerId, petRow.owner_id, labels));
  return {
    day,
    items: kinds.map((k) => {
      const entries = byKind[k] || [];
      const last = entries[0] || null;
      return {
        kind: k,
        label: CHECKIN_KINDS[k].label,
        count: entries.length,
        entries,
        done: !!last,
        who: last ? last.who : '',
        at: last ? last.at : null,
        mine: !!(last && last.mine),
      };
    }),
  };
}

/**
 * 记一次。同一个人同一件 60 秒内已经记过 → 当成连点，回那一条（created:false, dup:true），不新建。
 *   判断和插入写在一条语句里（本仓没有事务）：两下几乎同时到也最多多一条，前端还有「撤回」兜着。
 * 只认这只今天在摆的那几格，别的 kind 一律不收。
 */
export async function checkIn(petRow, userId, kind) {
  if (!visibleKinds(petRow).includes(kind)) return { ok: false, reason: 'bad_kind' };
  const day = cstDay();
  const { rows } = await sql`
    INSERT INTO pet_checkins (pet_id, day, kind, by_user)
    SELECT ${petRow.id}, ${day}::date, ${kind}, ${userId}::uuid
    WHERE NOT EXISTS (
      SELECT 1 FROM pet_checkins
      WHERE pet_id = ${petRow.id} AND day = ${day}::date AND kind = ${kind} AND by_user = ${userId}::uuid
        AND at > now() - interval '60 seconds'
    )
    RETURNING id, at
  `;
  if (rows[0]) return { ok: true, created: true, day, entryId: String(rows[0].id), at: rows[0].at };
  const { rows: ex } = await sql`
    SELECT id, at FROM pet_checkins
    WHERE pet_id = ${petRow.id} AND day = ${day}::date AND kind = ${kind} AND by_user = ${userId}::uuid
    ORDER BY at DESC LIMIT 1`;
  return { ok: true, created: false, dup: true, day, entryId: ex[0] ? String(ex[0].id) : null };
}

/** 删一条：只能删自己今天记的那一条（按 entry id）。回被删的那条 { id, kind } 或 null。 */
export async function removeEntry(petId, userId, entryId) {
  const id = String(entryId || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { rows } = await sql`
    DELETE FROM pet_checkins
    WHERE id = ${id}::uuid AND pet_id = ${petId} AND day = ${cstDay()}::date AND by_user = ${userId}::uuid
    RETURNING id, kind
  `;
  return rows[0] ? { id: String(rows[0].id), kind: rows[0].kind } : null;
}

/** 老体验版（1.3.0–1.3.2）的 op:'undo'：删自己今天这件最新那一条。回被删那条的 id 或 null。 */
export async function undoCheckIn(petId, userId, kind) {
  const { rows } = await sql`
    DELETE FROM pet_checkins WHERE id = (
      SELECT id FROM pet_checkins
      WHERE pet_id = ${petId} AND day = ${cstDay()}::date AND kind = ${kind} AND by_user = ${userId}::uuid
      ORDER BY at DESC LIMIT 1
    )
    RETURNING id
  `;
  return rows[0] ? String(rows[0].id) : null;
}

/**
 * 最近 7 天（含今天）：{ days:[{ day, items:[{ kind, label, entries:[{who, at}] }] }] }，今天在最前；每天里按时间先后。
 *   摆哪几件：这只现在在摆的那几件 + 那天真记过的（主人中途改过打卡项也不丢记录）。
 *   🔴 只列事实：不算连续天数、不打分、不排谁做得多（lib/pet-profile.js 去数值化）。
 */
export async function weekBoard(petRow, viewerId, days = 7) {
  const petId = petRow.id;
  const today = cstDay();
  const n = Math.max(1, Math.min(14, Number(days) || 7));
  const [{ rows }, labels] = await Promise.all([
    sql`SELECT id, kind, by_user, at, to_char(day, 'YYYY-MM-DD') AS d FROM pet_checkins
        WHERE pet_id = ${petId} AND day > ${today}::date - ${n}::int AND day <= ${today}::date
        ORDER BY at ASC, id ASC`,
    memberLabels(petId),
  ]);
  const kinds = visibleKinds(petRow);
  const byDay = {};
  for (const r of rows) {
    const e = entryOf(r, viewerId, petRow.owner_id, labels);
    ((byDay[r.d] = byDay[r.d] || {})[r.kind] = byDay[r.d][r.kind] || []).push({ who: e.who, at: e.at });
  }
  const out = [];
  const base = new Date(today + 'T00:00:00Z');
  for (let i = 0; i < n; i++) {
    const d = new Date(base.getTime() - i * 86400000).toISOString().slice(0, 10);
    const got = byDay[d] || {};
    const list = ORDER.filter((k) => kinds.includes(k) || got[k]);
    out.push({ day: d, items: list.map((k) => ({ kind: k, label: CHECKIN_KINDS[k].label, entries: got[k] || [] })) });
  }
  return { today, days: out };
}

/** 主人给这只选打卡项。空数组＝一格都不要；传 null＝回到按物种默认。 */
export async function setKinds(petId, ownerId, kinds) {
  const v = kinds === null ? null : cleanKinds(kinds);
  if (kinds !== null && !v) return null;
  const { rows } = await sql`
    UPDATE pets SET checkin_kinds = ${v === null ? null : JSON.stringify(v)}::jsonb, updated_at = now()
    WHERE id = ${petId} AND owner_id = ${ownerId}::uuid
    RETURNING id, species, profile, checkin_kinds, owner_id
  `;
  return rows[0] || null;
}
