// POST /api/pet/health { petId, ops:[…] } — 健康记录按条写（2026-09-30 · 家人一起养第二期 2a）
//   ops 的格式和规矩见 lib/pet-health-ops.js。回 { ok, health }（写完之后库里最新的那份 profile.health）。
//   为什么要单开一个口子、不在 PATCH /api/pets/:id 里加：PATCH 那条是「整份」的老路（老版本小程序一直在用，得原样留着），
//   两种语义挤在一个口子里，哪天有人改 PATCH 的合并规矩就会把按条写一起带歪。
//   权限（2c · 2026-09-30）：主人能记 / 改 / 删全部；家人能记，改和删只限自己记的那条（别人记的只能看），文字格只有主人能改。
//   每条新记的记下是谁记的（by.uid），改的人不算记的人。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { requirePetAccess, OWNER, FAMILY } from '../../lib/pet-access.js';
import { applyHealthOps, cleanOps } from '../../lib/pet-health-ops.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { corsPreflight, error, json, readJson } from '../../lib/http.js';
import { getPetById } from '../../lib/pets.js';
import { activeMembership } from '../../lib/pet-members.js';
import { openidOf } from '../../lib/family-reminders.js';
import { pushFamilyNote } from '../../lib/reminder-push.js';
import { sql } from '../../lib/db.js';
import { notify } from '../../lib/social-notify.js';

// 共养推送 #3 用：这一批记的是哪一类（取第一条新记的 kind → 短词）；没有新记（只改/删）就不推。
const KIND_WORD = { weights: '体重', poops: '便便', medications: '喂药', vaccines: '疫苗', deworming: '驱虫', cares: '护理', symptoms: '身体状况' };
function famRecordWord(ops) {
  const up = (Array.isArray(ops) ? ops : []).find((o) => o && o.op === 'upsert' && o.kind);
  return up ? (KIND_WORD[up.kind] || '一笔') : '';
}
// 这一批里哪几下是【新记的】（排 bug 5-18 · 2026-10-13）：upsert 既是「新记」也是「改」，以前一律当新记推「记了一笔」，
//   家人改自己记过的那条体重，主人也收到一条。要在写之前看：库里已经有这个 id 的＝改，没有的＝新记。
async function newUpserts(petId, ops) {
  const ups = (Array.isArray(ops) ? ops : []).filter((o) => o && o.op === 'upsert' && o.kind && o.entry);
  if (!ups.length) return [];
  const { rows } = await sql`SELECT profile->'health' AS h FROM pets WHERE id = ${petId} LIMIT 1`;
  const h = (rows[0] && rows[0].h) || {};
  return ups.filter((o) => !(Array.isArray(h[o.kind]) && h[o.kind].some((x) => x && String(x.id) === String(o.entry.id))));
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const body = await readJson(req);
    const petId = String((body && body.petId) || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);
    await assertRateLimit({ scope: 'pet_health_ops', subject: auth.userId, limit: 120, windowSeconds: 60 });
    const { role } = await requirePetAccess(petId, auth.userId, { allow: [OWNER, FAMILY] });
    const ops = cleanOps(body.ops);
    const fresh = role === FAMILY ? await newUpserts(petId, ops).catch(() => []) : [];
    const health = await applyHealthOps(petId, ops, auth.userId, { onlyOwn: role === FAMILY });
    // 共养推送 #3：家人【新记】了一笔 → 问候页给主人和其他家人各记一条 + 微信推主人（只家人记的；改 / 删不推）。
    //   问候页那条是排 bug 5-9（2026-10-13）补的：隐私补充文档早就写着「记了一笔……其他人会在问候页收到一条消息」，以前只推了微信。
    //   没票只站内、全程 try 吞掉不影响记录。
    if (role === FAMILY && fresh.length) {
      try {
        const what = famRecordWord(fresh);
        const pet = await getPetById(petId);
        if (what && pet && pet.ownerId) {
          const entryId = String(fresh[0].entry.id || '');
          const { rows: mem } = await sql`SELECT user_id FROM pet_members WHERE pet_id = ${petId} AND status = 'active'`;
          const to = [String(pet.ownerId), ...mem.map((r) => String(r.user_id))].filter((u) => u && u !== String(auth.userId));
          for (const r of [...new Set(to)]) {
            try {
              await notify({ targetOwnerId: r, targetPetId: petId, type: 'family_record', actorUserId: auth.userId, subjectId: what,
                dedupeKey: `family_record|${r}|${petId}|e:${entryId}` });
            } catch (e) { /* 一个人写不进不影响别人 */ }
          }
          const ownerOpenid = await openidOf(pet.ownerId);
          if (ownerOpenid) {
            const me = await activeMembership(petId, auth.userId);
            const who = String((me && me.label) || '家里人').slice(0, 6);
            await pushFamilyNote(ownerOpenid, { who, petName: pet.name, what: `记了一笔：${what}` }, `pages/pet/pet?petId=${encodeURIComponent(petId)}`, req);
          }
        }
      } catch (e) { /* 推送失败不影响记录 */ }
    }
    return json(res, 200, { ok: true, health }, req);
  } catch (e) { return error(res, e, req); }
}
