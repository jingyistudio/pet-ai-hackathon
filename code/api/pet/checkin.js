// /api/pet/checkin — 家人分工打卡「今天谁做了什么」（2026-10-07 入场券批 F · 规矩在 lib/pet-checkins.js 文件头）
//
// GET  ?petId=                          今天这只的打卡格（主人还多带「打卡项设置」）；每格带 count / entries（G1）
// GET  ?petId=&view=week                最近 7 天谁做了什么（G1 · 2026-10-12）：主人和家人都能看
// POST { op:'check',  petId, kind }     记一次（G1 起一天能记好几条；同一个人 60 秒内连点算一次）→ 回 entryId
// POST { op:'remove', petId, entryId }  删一条：只能删自己今天记的（G1）
// POST { op:'undo',   petId, kind }     老体验版 1.3.0–1.3.2 用的：删自己今天这件最新那一条
// POST { op:'kinds',  petId, kinds }    主人选这只要哪几项（kinds=null 回到按物种默认）
//
// 🔒 只有主人和这只的家人进得来；不是的一律回「找不到」，不告诉对方这只存不存在（同 api/pet/family.js）。
// 打了卡：问候页给主人和其他家人各记一条（family_checkin，点名用主人起的称呼）；
//   微信推送一人一只一天最多一条（一次性订阅本来就要他自己点过「允许」，再加一道防刷屏）。
import { ensureReady } from '../../lib/init.js';
import { sql } from '../../lib/db.js';
import { requireAuth } from '../../lib/auth.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { corsPreflight, error, json, noStore, readJson } from '../../lib/http.js';
import { familyFeature, activeMembership } from '../../lib/pet-members.js';
import { CHECKIN_KINDS, todayBoard, weekBoard, checkIn, removeEntry, undoCheckIn, setKinds, defaultKinds, cleanKinds, memberLabels } from '../../lib/pet-checkins.js';
import { notify, cstDay, cstDayStartIso } from '../../lib/social-notify.js';
import { openidOf } from '../../lib/family-reminders.js';
import { pushFamilyNote } from '../../lib/reminder-push.js';

async function loadPet(petId) {
  const { rows } = await sql`
    SELECT id, owner_id, name, species, profile, checkin_kinds FROM pets
    WHERE id = ${petId} AND status = 'ready' LIMIT 1`;
  return rows[0] || null;
}

async function roleOf(pet, userId) {
  if (!pet) return null;
  if (String(pet.owner_id) === String(userId)) return 'owner';
  if (familyFeature() && (await activeMembership(pet.id, userId))) return 'member';
  return null;
}

async function boardFor(pet, userId, role) {
  const board = await todayBoard(pet, userId);
  if (role === 'owner') {
    const chosen = cleanKinds(pet.checkin_kinds);
    board.settings = {
      chosen: chosen || defaultKinds(pet.species),
      isDefault: !chosen,
      all: Object.keys(CHECKIN_KINDS).map((k) => ({ kind: k, label: CHECKIN_KINDS[k].label })),
    };
  }
  return board;
}

// 打了卡 → 问候页记一条 + 微信（一人一只一天最多一条）。全程 best-effort：推送失败绝不影响打卡本身。
//   G1（2026-10-12）：问候页每记一条出一条（dedupeKey 按 entry，不再按天）；微信照旧只在今天第一条时推。
async function tellOthers(pet, actorId, kind, entryId, req) {
  const { rows: mem } = await sql`SELECT user_id FROM pet_members WHERE pet_id = ${pet.id} AND status = 'active'`;
  const recipients = [String(pet.owner_id), ...mem.map((r) => String(r.user_id))].filter((u) => u && u !== String(actorId));
  if (!recipients.length) return;
  const day = cstDay();
  const labels = await memberLabels(pet.id);
  for (const r of recipients) {
    try {
      await notify({
        targetOwnerId: r, targetPetId: pet.id, type: 'family_checkin', actorUserId: actorId, subjectId: kind,
        dedupeKey: `family_checkin|${r}|${pet.id}|e:${entryId}`,
      });
      // 今天推过这只的打卡没有：用单独一条「今天已推过」记（排 bug 4-24 / 5-19 · 2026-10-13）。
      //   以前数问候条数（== 1 才推）——删一条打卡会把对应问候一起收掉，再记一次条数又回到 1，当天又推一遍。
      try {
        await assertRateLimit({ scope: 'family_checkin_push', subject: `${r}|${pet.id}|${day}`, limit: 1, windowSeconds: 86400 });
      } catch (e) { continue; } // 今天已经推过这只的打卡了
      const openid = await openidOf(r);
      if (!openid) continue;
      const who = String(actorId) === String(pet.owner_id) ? '主人' : (labels[String(actorId)] || '家里人');
      await pushFamilyNote(openid, { who, petName: pet.name, what: CHECKIN_KINDS[kind].done }, 'pages/inbox/inbox', req);
    } catch (e) { /* 推送 / 问候失败不影响打卡 */ }
  }
}

// 删了一条 → 问候页里这一条对应的消息也收掉（别让家里人看到一件没发生的事）。
//   老格式（G1 之前按天去重的那条）：这个人今天这件一条都不剩了，再把按天那条也收掉。
async function forgetNotices(pet, actorId, kind, entryId) {
  try {
    await sql`DELETE FROM social_notifications
              WHERE type = 'family_checkin' AND target_pet_id = ${pet.id} AND dedupe_key LIKE ${'%|e:' + entryId}`;
    const { rows } = await sql`SELECT 1 FROM pet_checkins
              WHERE pet_id = ${pet.id} AND day = ${cstDay()}::date AND kind = ${kind} AND by_user = ${actorId}::uuid LIMIT 1`;
    if (!rows.length) {
      await sql`DELETE FROM social_notifications
                WHERE type = 'family_checkin' AND target_pet_id = ${pet.id} AND subject_id = ${kind}
                  AND actor_user_id = ${actorId}::uuid AND created_at >= ${cstDayStartIso(cstDay())}::timestamptz
                  AND dedupe_key NOT LIKE '%|e:%'`;
    }
  } catch (e) { /* noop */ }
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    noStore(res);
    const auth = await requireAuth(req);
    const userId = auth.userId;

    if (req.method === 'GET') {
      const petId = String((req.query && req.query.petId) || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      const pet = await loadPet(petId);
      const role = await roleOf(pet, userId);
      if (!role) return json(res, 404, { error: '找不到' }, req);
      if (String((req.query && req.query.view) || '') === 'week') return json(res, 200, { role, ...(await weekBoard(pet, userId)) }, req);
      return json(res, 200, { role, ...(await boardFor(pet, userId, role)) }, req);
    }

    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
    const body = (await readJson(req)) || {};
    const op = String(body.op || '').trim();
    const petId = String(body.petId || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);
    await assertRateLimit({ scope: 'pet_checkin', subject: userId, limit: 60, windowSeconds: 600 });
    const pet = await loadPet(petId);
    const role = await roleOf(pet, userId);
    if (!role) return json(res, 404, { error: '找不到' }, req);

    if (op === 'check') {
      const kind = String(body.kind || '').trim();
      const r = await checkIn(pet, userId, kind);
      if (!r.ok) return json(res, 200, { error: '今天没有这一项', code: 'bad_kind', ...(await boardFor(pet, userId, role)) }, req);
      if (r.created) {
        try {
          await sql`INSERT INTO events (event_name, pet_id, user_id, source, payload)
                    VALUES ('family_checkin', ${pet.id}, ${userId}::uuid, 'pet_checkin', ${JSON.stringify({ kind, role })}::jsonb)`;
        } catch (e) { /* noop */ }
        await tellOthers(pet, userId, kind, r.entryId, req);
      }
      return json(res, 200, { ok: true, created: r.created, dup: !!r.dup, entryId: r.entryId, role, ...(await boardFor(pet, userId, role)) }, req);
    }
    if (op === 'remove') {
      const gone = await removeEntry(pet.id, userId, body.entryId);
      if (gone) await forgetNotices(pet, userId, gone.kind, gone.id);
      return json(res, 200, { ok: true, removed: !!gone, role, ...(await boardFor(pet, userId, role)) }, req);
    }
    if (op === 'undo') {
      const kind = String(body.kind || '').trim();
      const goneId = await undoCheckIn(pet.id, userId, kind);
      if (goneId) await forgetNotices(pet, userId, kind, goneId);
      return json(res, 200, { ok: true, undone: !!goneId, role, ...(await boardFor(pet, userId, role)) }, req);
    }
    if (op === 'kinds') {
      if (role !== 'owner') return json(res, 403, { error: '只有主人能改打卡项' }, req);
      const next = await setKinds(pet.id, userId, body.kinds === null ? null : body.kinds);
      if (!next) return json(res, 400, { error: '打卡项不对' }, req);
      return json(res, 200, { ok: true, role, ...(await boardFor({ ...pet, ...next }, userId, role)) }, req);
    }
    return json(res, 400, { error: 'unknown op' }, req);
  } catch (e) {
    return error(res, e, req);
  }
}
