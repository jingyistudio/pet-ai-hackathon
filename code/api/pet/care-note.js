//   POST { token, items, text?, label?, code? }         帮忙照看的朋友记一笔（零登录，凭限时交接 token）→ { ok, note }
//   GET  ?token=                                         这张卡生效以来的记录（拿着同一张卡的几个朋友互相看得到）→ { ok, items }
//   GET  ?petId=[&before=]                               主人看全部（要登录 + 是主人；含已隐藏的，带 hidden）→ { ok, items, nextBefore }
//   POST { petId, hide: <id> } / { petId, show: <id> }   主人隐藏 / 恢复一条 → { ok, id, hidden }
//
//   🔒 红线（方案 CARE_SHARING_PLAN §10.1，替换 07-07 T-FOSTER「寄养人只读」那一条；其余六条不变）：
//   · 寄养人不能改主人的任何档案，只能往 care_notes【追加】；主人能隐藏；卡一失效就不能再追加（每次实时回源判活，不靠缓存）。
//   · 不存记录人的微信身份：openid 只在这一次请求里给内容安全用（x-wx-openid 或前端静默 wx.login 的 code），不落库。
//   · 公开 bearer 入口：自由文字的内容安全【不通过或没审成（skipped）一律拒绝】——照 boarding-assistant.js，宁可拒，
//   · 限频：同一张卡每分钟 6 次、每天 30 次，另按 IP 每分钟 30 次。
//   · 不进 lib/public-surface.js 的公网白名单：这个接口只从小程序网关来。
//   · 零登录看卡不破：前端只在点「记好了」那一刻静默 wx.login 拿 code（见 pages/care）。
import { ensureReady } from '../../lib/init.js';
import { requireAuth, getWxOpenid } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { resolveBoardingToken } from '../../lib/boarding.js';
import { checkText } from '../../lib/wechat-sec.js';
import { code2Session } from '../../lib/wechat.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { sql } from '../../lib/db.js';
import { clientIp, corsPreflight, json, error, noStore, readJson } from '../../lib/http.js';
import { requirePetAccess, OWNER, FAMILY } from '../../lib/pet-access.js';
import {
  cleanItems, cleanLine, addCareNote, listForCard, listForOwner, setCareNoteHidden,
  LABEL_PRESETS, MAX_TEXT, MAX_LABEL,
} from '../../lib/care-notes.js';

// 内容安全用的 openid：同 boarding-assistant.js——① 网关注入的 x-wx-openid；② 前端静默 wx.login 的 code 换；③ 都没有 → null。
async function resolveOpenid(req, code) {
  const injected = getWxOpenid(req);
  if (injected) return injected;
  if (code) { try { const wx = await code2Session(String(code)); return (wx && wx.openid) || null; } catch (e) { /* 换不到 → 匿名送审 */ } }
  return null;
}

// 主人那一路：登录 + 是这只的主人（没登录 401 / 没这只 404 / 不是主人 403）。
async function ownerPet(req, petId) {
  const auth = await requireAuth(req);
  const pet = await getPetById(petId);
  if (!pet) { const e = new Error('Pet not found'); e.status = 404; throw e; }
  if (pet.ownerId !== auth.userId) { const e = new Error('Forbidden'); e.status = 403; throw e; }
  return { auth, pet };
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();

    if (req.method === 'GET') {
      const token = String((req.query && req.query.token) || '').trim();
      const petId = String((req.query && req.query.petId) || '').trim();
      if (token) {
        await assertRateLimit({ scope: 'care_note_read_token', subject: token, limit: 60, windowSeconds: 60 });
        await assertRateLimit({ scope: 'care_note_read_ip', subject: clientIp(req), limit: 180, windowSeconds: 60 });
        const resolved = await resolveBoardingToken(token);
        if (!resolved) return json(res, 200, { ok: false, reason: 'expired' }, req);
        const items = await listForCard({ petId: resolved.petId, ownerId: resolved.ownerId, since: resolved.createdAt, limit: 20 });
        return json(res, 200, { ok: true, items }, req);
      }
      if (petId) {
        // 家人一起养（2026-09-30 · 2c）：家人也看得到朋友记的照看记录（§3 表「能看」），主人隐藏掉的不给家人看。
        const auth = await requireAuth(req);
        const { pet, role } = await requirePetAccess(petId, auth.userId, { allow: [OWNER, FAMILY] });
        const data = await listForOwner({ petId: pet.id, ownerId: pet.ownerId, before: req.query && req.query.before, visibleOnly: role !== OWNER });
        return json(res, 200, Object.assign({ ok: true }, data), req);
      }
      return json(res, 400, { error: 'token or petId required' }, req);
    }

    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
    const body = (await readJson(req)) || {};

    // 主人隐藏 / 恢复一条
    if (body.petId && (body.hide || body.show)) {
      const { auth, pet } = await ownerPet(req, String(body.petId));
      const r = await setCareNoteHidden({ petId: pet.id, ownerId: auth.userId, id: body.hide || body.show, hidden: !!body.hide });
      if (!r) return json(res, 404, { error: '这条记录不在了' }, req);
      return json(res, 200, Object.assign({ ok: true }, r), req);
    }

    // 朋友记一笔
    const token = String(body.token || '').trim();
    if (!token) return json(res, 400, { error: 'token required' }, req);
    await assertRateLimit({ scope: 'care_note_token', subject: token, limit: 6, windowSeconds: 60 });
    await assertRateLimit({ scope: 'care_note_token_day', subject: token, limit: 30, windowSeconds: 86400 });
    await assertRateLimit({ scope: 'care_note_ip', subject: clientIp(req), limit: 30, windowSeconds: 60 });

    const resolved = await resolveBoardingToken(token);
    if (!resolved) return json(res, 200, { ok: false, reason: 'expired' }, req);
    const pet = await getPetById(resolved.petId);
    // 卡是上一任主人发的（宠物后来交给了新主人）→ 当失效：记下来的东西不能落进新主人的宠物名下、再通知给旧主人。
    if (!pet || !resolved.ownerId || String(pet.ownerId || '') !== String(resolved.ownerId)) {
      return json(res, 200, { ok: false, reason: 'expired' }, req);
    }

    const items = cleanItems(body.items);
    const text = cleanLine(body.text, MAX_TEXT);
    const label = cleanLine(body.label, MAX_LABEL);
    if (!Object.keys(items).length && !text) {
      return json(res, 400, { ok: false, reason: 'empty', error: '点一下 TA 今天怎么样，或者写一句话' }, req);
    }

    // 内容安全：自由文字（那句话 + 自己写的称呼）一律送审；不通过或没审成都拒——公开 bearer 入口宁可拒。
    const free = [LABEL_PRESETS.includes(label) ? '' : label, text].filter(Boolean).join(' ');
    if (free) {
      const openid = await resolveOpenid(req, body.code);
      const sec = await checkText(free, { openid, scene: 2, req });
      if (!sec.pass || sec.skipped) {
        return json(res, 200, { ok: false, reason: 'security', error: '这句话暂时记不上，换个说法试试' }, req);
      }
    }

    const note = await addCareNote({ petId: pet.id, ownerId: resolved.ownerId, tokenKey: resolved.tokenKey, items, text, label });

    // 埋点（看板「照护卡上有没有人记过」）：直写 events，同 api/pet/boarding.js 里 boarding_card_opened 的写法。
    //   前端不埋，所以不进 /api/events 的白名单——进了反而谁都能从公网往里灌。best-effort，失败不影响记下来。
    try {
      await sql`INSERT INTO events (event_name, pet_id, source, payload) VALUES ('care_note_created', ${pet.id}, 'boarding', '{}'::jsonb)`;
    } catch (e) { /* 埋点失败不影响主流程 */ }
    try {
      const { notify } = await import('../../lib/social-notify.js');
      await notify({ targetOwnerId: resolved.ownerId, targetPetId: pet.id, type: 'care_note' });
    } catch (e) { /* 通知失败不影响记下来 */ }

    return json(res, 200, { ok: true, note }, req);
  } catch (e) {
    return error(res, e, req);
  }
}
