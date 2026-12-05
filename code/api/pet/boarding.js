// GET /api/pet/boarding?token=<交接token>  |  ?petId=<id>
// 寄养交接卡：寄养人/寄养店打开看到的照护卡（身份 + profile.boarding 快照）。
//   店家场景走 ?token=（冷启动 §C，限时+可撤销的短 token）；petId 仅主人本人预览（须登录+owner 校验，
//   2026-07-07 堵洞：老分享链接带 petId 曾对任何人返回含主人电话的整卡=永久公开链接，违反「限时可撤销」红线）；
//   NFC 实体牌永远只打开公开名片，绝不作为照护资料凭证。
// 🔒 只暴露 profile.boarding 这一份（主人 App 组好的照护展示 + 联系方式快照），
//    绝不带 pet_logs 私密日记、expenses/walks/daily/lost/健康明细等其它私域字段。主人没做寄养卡时返回 ready:false。
//    · health＝健康要点现算自最新的 profile.health，只含 careLine 里本来就有的那几类 + 护理（lib/pet-facts careHealthFor），
//      体重历史 / 不舒服 / 便便照旧不带；
//    · notes＝「这几天的照看记录」：拿着这张卡的人只看得到这张卡生效以来、没被主人隐藏的（lib/care-notes listForCard）。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { getOwnerContact } from '../../lib/owner.js';
import { resolveBoardingToken } from '../../lib/boarding.js';
import { careHealthFor } from '../../lib/pet-facts.js';
import { cleanSkills } from '../../lib/pet-skills.js';
import { listForCard } from '../../lib/care-notes.js';
import { sql } from '../../lib/db.js';
import { clientIp, corsPreflight, json, error, noStore } from '../../lib/http.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';

// 唯一的对外投影：只挑 profile.boarding + 身份字段，私域一律不出现（gate 收口于此，token/petId 两路共用）。
async function buildBoardingResponse(pet, extra) {
  const profile = (pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const b = profile.boarding;
  if (!b || typeof b !== 'object') return { ready: false, name: pet.name || 'TA' }; // 主人还没做寄养卡

  // §3 UGC fail-closed：形象图未过内容安全则回退默认头像。
  const approved = await isPublicImageApproved(pet.id, pet.imageUrlRaw);
  const avatar = approved ? (resolveStoredMediaUrl(pet.imageUrl) || getDefaultAvatarUrl()) : getDefaultAvatarUrl();

  // 联系方式取【服务端最新】覆盖快照(2026-07-04)：快照是「生成寄养卡那一刻」的旧值，主人后来改了
  //   号码旧卡不会跟新——owner_contacts 有最新就用最新，没有(老用户没同步过)保留快照兜底。
  let boarding = b;
  if (pet.ownerId) {
    try {
      const live = await getOwnerContact(pet.ownerId);
      // canTreat（紧急可先送医）也算有效覆盖：主人后来改了这个勾选，旧卡快照必须跟着最新。
      if (live && (live.phone || live.wechat || live.backup || live.emergencyVet || typeof live.canTreat === 'boolean')) {
        boarding = Object.assign({}, b, { owner: live });
      }
    } catch (e) { /* 读失败保留快照，不影响交接卡打开 */ }
  }

  return Object.assign({
    ready: true,
    name: pet.name || 'TA',
    avatar,
    //   形象图没过内容安全就一个都不给。主人没做过会动版＝空串，前端只站静态形象。
    //   ⚠️ pets.js 里已经 resolveStoredMediaUrl 过了，这里别再套一次（resolve(null) 会兜底成官方猫）。
    idleWebp: approved ? (pet.idleWebp || '') : '',
    idleGif: approved ? (pet.idleGif || '') : '',
    breedAge: [pet.breed, pet.age].filter(Boolean).join(' · '),
    // 物种：照护卡上「厕所 / 遛弯」这类分组标题要按物种换说法（鱼和蛇没有厕所也不遛）。
    //   只是一个物种码，不含任何隐私信息，对外看卡也安全。
    species: pet.species || '',
    persona: [pet.personaType, pet.personaName].filter(Boolean).join(' · '),
    bio: pet.bio || '',
    // 会的本领（2026-09-18）：主人从清单里挑的最多 3 样，照护卡舞台右边那排圆钮。只会是清单里的词（cleanSkills），没挑＝空数组。
    skills: cleanSkills(profile.skills),
    boarding, // {basicsLine, careLine, feeding, forbidden, toilet, cautions, habit, feedWhat, returnDate, note, recap, owner(最新)}
    //   boarding.careLine（做卡那一刻的旧快照）照留，给还没更新的老版本小程序用。
    health: safeHealth(pet, extra && extra.expiresAt),
  }, extra || {});
}

// 新算的这块万一碰上一份怪数据抛错，不能把整张照护卡拖成打不开——算不出就不带（前端照旧显示 careLine 旧快照）。
function safeHealth(pet, until) {
  try { return careHealthFor(pet, { until }); } catch (e) { console.warn('[pet/boarding] 健康要点算不出来，先不带:', e && e.message); return undefined; }
}

// 「这几天的照看记录」：读失败就当没有，绝不影响看卡。
async function safeNotes(args) {
  try { return await listForCard(args); } catch (e) { console.warn('[pet/boarding] 照看记录读取失败，先不显示:', e && e.message); return []; }
}

export default async function handler(req, res) {
  corsPreflight(res);
  noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  try {
    await ensureReady();
    const token = (req.query?.token || '').trim();
    const petId = (req.query?.petId || '').trim();

    // ① 店家场景：凭限时交接 token（默认落点）。校验 active + 未过期，失效则显式告知（前端显示「卡已失效」）。
    if (token) {
      await assertRateLimit({ scope: 'boarding_card_token', subject: token, limit: 60, windowSeconds: 60 });
      await assertRateLimit({ scope: 'boarding_card_ip', subject: clientIp(req), limit: 180, windowSeconds: 60 });
      const resolved = await resolveBoardingToken(token);
      if (!resolved) return json(res, 200, { ready: false, expired: true }); // 过期/作废/无效，统一失效态
      const pet = await getPetById(resolved.petId);
      if (!pet) return json(res, 200, { ready: false, expired: true });
      // 埋点（喂 B 看板「寄养卡打开数」）：店家零门槛只读打开一次记一条。best-effort，失败不影响看卡。
      try {
        await sql`
          INSERT INTO events (event_name, pet_id, source, payload)
          VALUES ('boarding_card_opened', ${pet.id}, 'boarding', '{}'::jsonb)
        `;
      } catch (e) { /* 埋点失败不影响主流程 */ }
      // 回音（T-ECHO）：这条 INSERT 是直写 events 表、不经过 /api/events 的 handler，
      // 所以 echoFromEvent 不会被触发 —— 必须在这里自己发一次，否则「朋友打开了你留的照护卡」永远为空。
      try {
        const { notify } = await import('../../lib/social-notify.js');
        await notify({ targetOwnerId: pet.ownerId, targetPetId: pet.id, type: 'boarding_open' });
      } catch (e) { /* 回音失败不影响看卡 */ }
      const notes = await safeNotes({ petId: pet.id, ownerId: resolved.ownerId, since: resolved.createdAt, limit: 10 });
      return json(res, 200, await buildBoardingResponse(pet, { expiresAt: resolved.expiresAt, notes }));
    }

    // ② 主人自己预览：petId 只对主人本人开放（没登录 401 / 不是主人 403）。
    //    非主人拿老分享链接打开会被拒——对外看卡一律走 ① 的限时可撤销 token。
    let pet = null;
    let viewerId = null;
    if (petId) {
      const auth = await requireAuth(req);
      viewerId = auth.userId;
      pet = await getPetById(petId);
      if (!pet) return json(res, 404, { error: 'Pet not found' });
      if (pet.ownerId !== auth.userId) return json(res, 403, { error: 'Forbidden' });
    }
    if (!pet) return json(res, 404, { error: 'Pet not found' });

    // 主人预览：看自己名下最近 10 条（不限哪张卡），和朋友那边看到的是同一种样子。
    const notes = await safeNotes({ petId: pet.id, ownerId: viewerId, since: null, limit: 10 });
    return json(res, 200, await buildBoardingResponse(pet, { notes }));
  } catch (e) { return error(res, e); }
}
