import { ensureReady } from '../../lib/init.js';
import { json, error, readJson, corsPreflight } from '../../lib/http.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { redeemClaimCode } from '../../lib/claim-card.js';
import { sql } from '../../lib/db.js';
import { createOriginPost } from '../../lib/provision-origin.js';

//
// POST /api/pet/claim { code }
//   所有领取卡印【同一个通用二维码】，扫码进来时系统并不知道是哪张卡，
//   完全靠主人输入的领取码（MM-XXXX-XX）定位并认领。
//   ⚠️ 这里只处理领取卡。金属身份牌走 /api/tag/*，两套凭据不共用端点、不可互相越权。
//
// 返回：
//   200 { ok:true, petId, pet }              领取成功（pet 只在这时第一次交给前端）
//   200 { ok:true, alreadyMine:true, petId } 你已经领过这只了
//   400 { needCode:true }                    没输码
//   400 { malformedCode:true }               格式不对（不计入尝试次数）
//   401 { wrongCode:true, attemptsLeft }     码不对 —— 与「码不存在」返回同一句话
//   409 { alreadyClaimed:true }              已被领取 / 已作废
//   429 { locked:true, lockedUntil } | { hardLocked:true } | 限流

async function logEvent(name, petId, userId) {
  try {
    await sql`INSERT INTO events (event_name, pet_id, user_id, source) VALUES (${name}, ${petId}, ${userId}::uuid, 'claim_card')`;
  } catch (e) { /* 埋点失败绝不影响主流程 */ }
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') { corsPreflight(res, req); res.statusCode = 204; res.end(); return; }
  if (req.method !== 'POST') { json(res, 405, { error: 'Method Not Allowed' }, req); return; }
  try {
    await ensureReady();
    const { userId } = await requireAuth(req);
    const body = await readJson(req);
    const code = String(body.code || '').trim();

    // 通用二维码下，攻击者是在【整个码空间】里盲猜（而非针对某一张卡），
    // 所以主防线是按账号限流。
    // ⚠️ 刻意不按 IP：微信 callContainer 下 clientIp 常是微信网关地址，按 IP 会误伤正常顾客。
    await assertRateLimit({ scope: 'claim_code_user', subject: userId, limit: 30, windowSeconds: 3600 });

    const r = await redeemClaimCode(code, userId);
    if (r.ok) {
      // visitor-2（2026-09-19）：自己再输一次领过的码（alreadyMine）不是新的一次领取，别重复记 claim_success。
      if (!r.alreadyMine) await logEvent('claim_success', r.petId, userId);
      //   alreadyMine 也调一次：第一次领取时手机超时、再输一次码 → 补上；发过的（哪怕他删了）不会再发。
      //   🔴 出错只记一笔，领取照样成功——领取是主线，第一条日常是锦上添花。
      let originPost = null;
      try { originPost = await createOriginPost(r.petId, userId); }
      catch (e) { console.warn('[claim] 第一条日常没发成', r.petId, e && e.message); await logEvent('origin_post_fail', r.petId, userId); }
      if (originPost) await logEvent('origin_post_created', r.petId, userId);
      const pet = await getPetById(r.petId);
      json(res, 200, {
        ok: true,
        petId: r.petId,
        alreadyMine: !!r.alreadyMine,
        // 这次领取顺手放进 TA 日常的那一条（没有＝null）。前端下一版据此在领取成功那屏说一声；老前端不读，不影响。
        //   thumbs＝白卡里横排的前 3 张小图地址（只给过了图审的，lib/provision-origin.js originThumbs）。
        originPost: originPost ? { id: originPost.id, from: String(originPost.title || '').replace(/^来自\s*/, ''), thumbs: originPost.thumbs || [] } : null,
        // 码对了才第一次把 TA 交给前端（揭晓留在输码之后）
        pet: pet ? { id: pet.id, name: pet.name, species: pet.species, breed: pet.breed, avatar: pet.imageUrl } : null,
      }, req);
      return;
    }

    switch (r.code) {
      case 'need_code': json(res, 400, { error: '请输入领取码', needCode: true }, req); return;
      case 'malformed': json(res, 400, { error: '这个码看起来不完整，再看看收到的那串', malformedCode: true }, req); return;
      case 'wrong_code':
        await logEvent('claim_code_fail', null, userId);
        json(res, 401, {
          error: '这个码对不上，再看看卡片', wrongCode: true,
          ...(r.attemptsLeft !== null && r.attemptsLeft !== undefined ? { attemptsLeft: r.attemptsLeft } : {}),
        }, req);
        return;
      case 'locked': json(res, 429, { error: '先歇一会儿，稍后再试', locked: true, lockedUntil: r.lockedUntil }, req); return;
      case 'hard_locked': json(res, 429, { error: '这张卡需要店家帮你重新开一下', hardLocked: true }, req); return;
      case 'already_claimed': json(res, 409, { error: '这张卡已经被领取了', alreadyClaimed: true }, req); return;
      default: json(res, 409, { error: '这张卡现在不能领取', alreadyClaimed: true }, req); return;
    }
  } catch (e) {
    error(res, e, req);
  }
}
