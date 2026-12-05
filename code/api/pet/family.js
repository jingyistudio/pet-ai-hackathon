// /api/pet/family — 「家人一起养」的名单和申请（第二期 2b · 2026-09-30）
//
// GET  ?mine=1                                    申请人自己：发过的申请 + 在哪几只家里（没同意的不带宠物任何信息）
// GET  ?petId=                                    主人：家人 / 待处理申请 / 邀请链接 / 不再接收的人；家人：只回自己那一条
// POST { op:'request', tagId | invite, label }    发申请（扫牌 / 点链接两条入口，给的东西一样，都要主人同意）
// POST { op:'cancel', requestId }                 申请人撤回自己的申请
// POST { op:'invite', petId }                    主人发一张邀请链接（7 天，谁拿到都能用来发申请，最多同时开 5 张）
// POST { op:'revoke-invite', petId, inviteId? }  主人收回一张（不带 inviteId＝全部收回）
// POST { op:'approve', requestId, label? }        主人同意（可顺手改称呼）
// POST { op:'reject', requestId, block? }         主人拒绝；block=true＝拒绝，不再接收
// POST { op:'remove', memberId, block? }          主人移除一位家人；block=true＝移除，不再接收
// POST { op:'relabel', memberId, label }          主人改称呼
// POST { op:'unblock', blockId }                  主人放开「不再接收」
// POST { op:'prefs', petId, dueReminders }       家人自己：到期提醒收不收（默认收）
// POST { op:'leave', petId }                      家人自己「不再一起照顾」
//
import { ensureReady } from '../../lib/init.js';
import { sql } from '../../lib/db.js';
import { requireAuth } from '../../lib/auth.js';
import { checkText } from '../../lib/wechat-sec.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { corsPreflight, error, json, noStore, readJson } from '../../lib/http.js';
import * as F from '../../lib/pet-members.js';
import { getPetById } from '../../lib/pets.js';
import { familyPetView } from '../../lib/pet-access.js';
import { setMemberPrefs, openidOf } from '../../lib/family-reminders.js';
import { pushFamilyNote } from '../../lib/reminder-push.js';

function bad(message, status = 400) { const e = new Error(message); e.status = status; return e; }

async function logEvent(name, petId, userId) {
  try {
    await sql`INSERT INTO events (event_name, pet_id, user_id, source) VALUES (${name}, ${petId || null}, ${userId}::uuid, 'pet_family')`;
  } catch (e) { /* noop */ }
}

function needUuid(v, what) {
  const s = String(v || '').trim();
  if (!F.isUuid(s)) throw bad(`缺少${what}`);
  return s;
}

// 称呼：点的是小程序给的那几个就直接用；自己打的送内容安全（家人名单主人看、以后「谁记的」家人之间也看得到）。
async function safeLabel(raw, auth, req, { required = false } = {}) {
  const label = F.cleanLabel(raw);
  if (!label) {
    if (required) throw bad('称呼不能空着');
    return '';
  }
  if (F.isPresetLabel(label)) return label;
  const sec = await checkText(label, { openid: auth.openid, scene: 1, req });
  if (sec.failClosed) throw bad('这会儿发不出去，过一会儿再试', 503);
  if (!sec.pass) throw bad('这个称呼换一个吧');
  return label;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    noStore(res);
    const auth = await requireAuth(req);
    const userId = auth.userId;
    if (!F.familyFeature()) return json(res, 503, { error: '一起照顾这个功能暂时关着' }, req);

    if (req.method === 'GET') {
      if (String((req.query && req.query.mine) || '') === '1') {
        return json(res, 200, await F.myFamily(userId), req);
      }
      const petId = String((req.query && req.query.petId) || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      const owner = await F.ownerFamily(petId, userId);
      if (owner) return json(res, 200, { role: 'owner', ...owner }, req);
      const me = await F.activeMembership(petId, userId);
      // 不是主人也不是家人：和「没有这只」回一样的话，不告诉对方这只存不存在。
      if (!me) return json(res, 404, { error: '找不到' }, req);
      // 家人拿到的是 familyPetView 那一份（lib/pet-access.js：没有开销、私密动态、主人联系方式）
      const pet = await getPetById(petId);
      return json(res, 200, { role: 'member', me, pet: familyPetView(pet) }, req);
    }

    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
    const body = (await readJson(req)) || {};
    const op = String(body.op || '').trim();

    if (op === 'request') {
      const tagId = String(body.tagId || '').trim();
      const invite = String(body.invite || '').trim();
      if (!tagId && !invite) throw bad('缺少入口');
      await assertRateLimit({ scope: 'family_request', subject: userId, limit: 10, windowSeconds: 3600 });
      await assertRateLimit({ scope: 'family_request_entry', subject: tagId || invite, limit: 30, windowSeconds: 3600 });
      const entry = await F.resolveEntry(tagId ? { tagId } : { invite });
      // 牌没绑 / 挂失了 / 走丢广播中 / 链接过期或被收回：一律同一句，不带宠物任何信息。
      if (!entry) return json(res, 404, { error: '这个入口现在加入不了，请家里人重新发一个邀请' }, req);
      const label = (await safeLabel(body.label, auth, req)) || '家里人';
      const r = await F.requestToJoin({ userId, entry, label });
      if (r.created) {
        await logEvent(entry.via === 'tag' ? 'family_request_tag' : 'family_request_link', entry.petId, userId);
        // 共养推送 #1：通知主人有人申请一起照顾。点名用申请人自己选的称呼（主人有权知道是谁要加入；不碰防走失/定位）。
        //   没票只走站内、不报错——整段 try 吞掉，绝不因为推送失败把申请这件事搞砸。
        try {
          const pet = await getPetById(entry.petId);
          const ownerOpenid = pet ? await openidOf(pet.ownerId) : '';
          if (ownerOpenid) {
            const who = String(label || '家里人').slice(0, 6);
            await pushFamilyNote(ownerOpenid, { who, petName: pet.name, what: '想和你一起照顾' }, `pages/family-manage/family-manage?petId=${encodeURIComponent(entry.petId)}`, req);
          }
        } catch (e) { /* 推送失败不影响申请 */ }
      }
      // 只回状态和申请编号；已经是家人才回 petId（他本来就看得到）。
      const out = { ok: true, state: r.state };
      if (r.requestId) out.requestId = r.requestId;
      if (r.state === 'member') out.petId = r.petId;
      return json(res, 200, out, req);
    }

    if (op === 'cancel') {
      await F.cancelMyRequest(needUuid(body.requestId, '申请'), userId);
      return json(res, 200, { ok: true }, req);
    }

    // 家人自己那边的开关：到期提醒收不收（默认收）
    if (op === 'prefs') {
      const petId = String(body.petId || '').trim();
      if (!petId) throw bad('petId required');
      if (typeof body.dueReminders !== 'boolean') throw bad('缺少开关');
      const prefs = await setMemberPrefs(petId, userId, { due: body.dueReminders });
      if (!prefs) return json(res, 404, { error: '找不到' }, req);
      return json(res, 200, { ok: true, dueReminders: prefs.due !== false }, req);
    }

    if (op === 'leave') {
      const petId = String(body.petId || '').trim();
      if (!petId) throw bad('petId required');
      await F.leavePet(petId, userId);
      await logEvent('family_leave', petId, userId);
      return json(res, 200, { ok: true }, req);
    }

    // 下面都是主人的操作：每一句 SQL 里都带着「这只是不是你的」，这里只做限流。
    await assertRateLimit({ scope: 'family_owner_ops', subject: userId, limit: 60, windowSeconds: 60 });

    if (op === 'invite') {
      const petId = String(body.petId || '').trim();
      if (!petId) throw bad('petId required');
      const inv = await F.createInvite(petId, userId);
      await logEvent('family_invite', petId, userId);
      return json(res, 200, { ok: true, invite: inv }, req);
    }
    if (op === 'revoke-invite') {
      const petId = String(body.petId || '').trim();
      if (!petId) throw bad('petId required');
      const inviteId = body.inviteId ? needUuid(body.inviteId, '要收回的邀请') : null;
      await F.revokeInvite(petId, userId, inviteId);
      return json(res, 200, { ok: true }, req);
    }
    if (op === 'approve') {
      const requestId = needUuid(body.requestId, '申请');
      const label = await safeLabel(body.label, auth, req);
      const member = await F.approveRequest(requestId, userId, label);
      await logEvent('family_approve', null, userId);
      // 共养推送 #2：通知家人主人同意了。memberView 刻意不带 userId/petId（不往公开视图塞 userId），
      //   从申请记录拿 petId + 家人 userId；没票只站内、try 吞掉不影响同意。
      if (member) {
        try {
          const { rows } = await sql`SELECT pet_id, user_id FROM pet_member_requests WHERE id = ${requestId}::uuid LIMIT 1`;
          const info = rows[0];
          if (info) {
            const openid = await openidOf(info.user_id);
            if (openid) {
              const pet = await getPetById(info.pet_id);
              await pushFamilyNote(openid, { who: '主人', petName: pet && pet.name, what: '同意啦，可以一起照顾了' }, `pages/pet/pet?role=family&petId=${encodeURIComponent(info.pet_id)}`, req);
            }
          }
        } catch (e) { /* 推送失败不影响同意 */ }
      }
      return json(res, 200, { ok: true, member }, req);
    }
    if (op === 'reject') {
      const block = body.block === true;
      const r = await F.rejectRequest(needUuid(body.requestId, '申请'), userId, { block });
      await logEvent(block ? 'family_block' : 'family_reject', r.petId, userId);
      return json(res, 200, { ok: true }, req);
    }
    if (op === 'remove') {
      const block = body.block === true;
      const r = await F.removeMember(needUuid(body.memberId, '家人'), userId, { block });
      await logEvent(block ? 'family_remove_block' : 'family_remove', r.petId, userId);
      return json(res, 200, { ok: true }, req);
    }
    if (op === 'relabel') {
      const label = await safeLabel(body.label, auth, req, { required: true });
      const member = await F.relabelMember(needUuid(body.memberId, '家人'), userId, label);
      return json(res, 200, { ok: true, member }, req);
    }
    if (op === 'unblock') {
      await F.unblock(needUuid(body.blockId, '要放开的人'), userId);
      return json(res, 200, { ok: true }, req);
    }

    return json(res, 400, { error: '不认识的操作: ' + op }, req);
  } catch (e) {
    // 前端要分得清的几种：满 5 个了 / 发不了（拉黑和冷却期说法一样）/ 是自己家的
    if (e && e.status && (e.full || e.held || e.own)) {
      return json(res, e.status, { error: e.message, full: !!e.full, held: !!e.held, own: !!e.own, soon: !!e.soon, ...(e.max ? { max: e.max } : {}) }, req);
    }
    return error(res, e, req);
  }
}
