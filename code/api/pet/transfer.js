// Permanent adoption / handoff API. It is feature-flagged (PET_TRANSFER_ENABLED) and,
// no anonymous bearer link can reveal the selected records or change ownership.
import { ensureReady } from '../../lib/init.js';
import { sql } from '../../lib/db.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { getVoiceProfile, listMemories } from '../../lib/pet-voice.js';
import {
  acceptTransfer,
  buildTransferSnapshot,
  cancelTransfer,
  cleanTransferScope,
  completeTransfer,
  createTransfer,
  handedOffTransfer,
  ownerTransfers,
  petHasOpenOrders,
  previewTransfer,
  selectedMemories,
  transferFeature,
  transferSummary,
} from '../../lib/pet-transfer.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { clientIp, corsPreflight, error, json, noStore, readJson } from '../../lib/http.js';

// 「这只是不是商家待售持有的」——必须直查库。
//   ⚠️ 不能用 getPetById 的返回值判断：lib/pets.js 的 rowToPet **刻意不映射 provision**
//      （那是内部台账，绝不下发给前端）。照着 pet.provision 判会恒为 undefined，
//      merchantSale 永远进不去，健康记录就不会被强制带走——而且不报错，是静默失效。
//   （2026-09-28 起它只管「卖宠交接健康记录强制跟着走」和界面说法；谁能用交接不再看它，人人都能用。）
async function isMerchantHeld(petId) {
  const { rows } = await sql`
    SELECT COALESCE((provision->>'forMerchant')::boolean, false) AS held FROM pets WHERE id = ${petId} LIMIT 1`;
  return !!(rows[0] && rows[0].held);
}

async function requireOwnedPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet) { const e = new Error('找不到这只 TA'); e.status = 404; throw e; }
  if (pet.ownerId !== userId) {
    // 2026-09-28：对方长按接下就当场交完了——原主人还开着这一页等，要认得出「已经到新家了」。
    //   ⚠️ 说法里必须留着「当前主人」四个字：老版本小程序按它认成「TA 现在不在你名下」（也是对的）；
    //      新版按「新家人手里」认成交完的回执。两边都不会落进「网络不稳」。
    if (await handedOffTransfer(petId, userId)) { const e = new Error('TA 已经交到新家人手里了，当前主人已经不是你'); e.status = 403; throw e; }
    const e = new Error('只有当前主人可以发起或完成转接'); e.status = 403; throw e;
  }
  return pet;
}

function transferPetPreview(pet) {
  return {
    id: pet.id,
    name: pet.name || 'TA',
    species: pet.species || '',
    breed: pet.breed || '',
    avatar: pet.imageUrl || '',
  };
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!['GET', 'POST'].includes(req.method)) return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    //   以前按人开门（商家待售宠物 / 白名单 / 拿着邀请），普通用户看不到「交给新主人」。
    //   真正的权限一直在下面每个动作自己身上：发起 / 收回 / 确认交出只认这只宠物现在的主人，接下只认有效邀请。
    //   ⚠️ 请求体只能读一次（流读完就没了），所以提到门口来读，下面各分支共用这一份。
    const body = req.method === 'POST' ? await readJson(req) : {};
    const feature = transferFeature(auth);
    if (!feature.available) return json(res, 200, { available: false, reason: feature.reason }, req);

    if (req.method === 'GET') {
      const token = String(req.query?.token || '').trim();
      if (token) {
        await assertRateLimit({ scope: 'transfer_invite_token', subject: token, limit: 20, windowSeconds: 60 });
        await assertRateLimit({ scope: 'transfer_invite_ip', subject: clientIp(req), limit: 60, windowSeconds: 60 });
        const transfer = await previewTransfer(token, auth.userId);
        if (!transfer) return json(res, 200, { available: true, ready: false, expired: true }, req);
        const pet = await getPetById(transfer.pet_id);
        if (!pet || pet.ownerId !== transfer.from_owner_id) return json(res, 200, { available: true, ready: false, expired: true }, req);
        // A recipient sees only the identity preview and an item count. The actual
        // health text, memories, and original-owner data stay sealed until completion.
        return json(res, 200, { available: true, ready: true, merchantSale: await isMerchantHeld(transfer.pet_id), transfer: transferSummary(transfer), pet: transferPetPreview(pet) }, req);
      }
      const petId = String(req.query?.petId || '').trim();
      if (!petId) return json(res, 400, { error: 'petId or token required' }, req);
      await requireOwnedPet(petId, auth.userId);
      return json(res, 200, {
        available: true,
        // 前端据此换一套说法：卖宠交接【不给勾选、没有等待期】，而送养那套要保留。
        //   不给这个字段，页面会照着「两边都想一想」讲，而后端其实当场就转走了——
        //   界面说的和实际发生的不一样，比功能没做还糟。
        merchantSale: await isMerchantHeld(petId),
        transfers: await ownerTransfers(petId, auth.userId),
        // The owner can choose only explicit, already-saved memory cards. Private
        // diary entries are deliberately absent from this list.
        memories: await listMemories(petId, auth.userId),
      }, req);
    }

    const op = String(body.op || '').trim();
    if (op === 'create') {
      const pet = await requireOwnedPet(String(body.petId || '').trim(), auth.userId);
      // 🔴 merchantSale【只能服务端判定，绝不能听客户端的】。
      //   2026-09-23 起冷静期对所有转让都是 0，merchantSale 不再是「有没有等待」的开关；
      //   但它还在做一件事——强制把健康记录（疫苗/驱虫/病史）打包进这次交接（见 cleanTransferScope）。
      //   客户端能传 = 任何普通用户的转让都能自称 merchantSale，把对方没打算给的健康数据强行带走。
      //   判定依据只有一个：这只宠物身上有没有我们发卡时打的「商家待售持有」标记
      //   （provision.forMerchant，见 api/admin/pet-provision.js 的 mint）。
      const merchantSale = await isMerchantHeld(pet.id);
      // 有没走完的订单（没付款 / 没送到 / 在退款）时交不出去（completeTransfer 的规矩）——
      //   2026-09-28 起对方一长按就要当场交完，所以在发出去之前就说清楚，别让对方长按了才碰壁。
      if (await petHasOpenOrders(pet.id)) {
        const e = new Error('TA 名下还有一笔订单没走完（没付款、还没送到或在退款），处理好再交给新主人'); e.status = 409; throw e;
      }
      const scope = cleanTransferScope(Object.assign({}, body.scope, { merchantSale }));
      const memories = await selectedMemories(pet.id, auth.userId, scope.memoryIds);
      const voice = scope.voiceProfile ? await getVoiceProfile(pet.id, auth.userId) : null;
      const snapshot = buildTransferSnapshot(pet, scope, voice, memories);
      const recipientUserId = String(body.recipientUserId || '').trim() || null;
      const { transfer, token } = await createTransfer({ pet, fromOwnerId: auth.userId, recipientUserId, scope, snapshot });
      return json(res, 200, {
        available: true, ok: true, transfer: Object.assign(transferSummary(transfer, { owner: true }), { invitationToken: token }),
        // The mini-program page uses this token as a parameter. A production URL Link
        // must be generated through the approved WeChat route before wide release.
        invitePath: '/pkg-shop/transfer/transfer?token=' + encodeURIComponent(token),
      }, req);
    }

    if (op === 'accept') {
      const token = String(body.token || '').trim();
      if (!token) return json(res, 400, { error: 'token required' }, req);
      await assertRateLimit({ scope: 'transfer_accept_token', subject: token, limit: 8, windowSeconds: 60 });
      await assertRateLimit({ scope: 'transfer_accept_ip', subject: clientIp(req), limit: 24, windowSeconds: 60 });
      // 新版邀请（scope.instant）接下就当场交完，回来的是 status='completed'；老邀请照旧停在等原主人确认。
      const transfer = await acceptTransfer(token, auth.userId);
      return json(res, 200, { available: true, ok: true, completed: transfer.status === 'completed', transfer: transferSummary(transfer) }, req);
    }

    if (op === 'cancel') {
      const transferId = String(body.transferId || '').trim();
      if (!transferId) return json(res, 400, { error: 'transferId required' }, req);
      const transfer = await cancelTransfer(transferId, auth.userId, body.reason || 'cancelled');
      return json(res, 200, { available: true, ok: true, transfer: transferSummary(transfer, { owner: transfer.from_owner_id === auth.userId }) }, req);
    }

    if (op === 'complete') {
      const transferId = String(body.transferId || '').trim();
      if (!transferId) return json(res, 400, { error: 'transferId required' }, req);
      const transfer = await completeTransfer(transferId, auth.userId);
      return json(res, 200, { available: true, ok: true, transfer: transferSummary(transfer, { owner: true }) }, req);
    }

    return json(res, 400, { error: 'Unsupported operation' }, req);
  } catch (e) { return error(res, e, req); }
}
