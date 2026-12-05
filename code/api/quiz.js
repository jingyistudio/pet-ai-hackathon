// POST /api/quiz  { persona, petId? }  →  { ok, reason? }
// 性格测验后置落库（write-through）。登录(或 openid)且已有宠物 → 把 persona 写进 pets；
// 匿名/未建宠物 → 仅返回 ok:false（前端已本地 setStorage，建宠物时会带上 persona）。best-effort。
// ⚠️ 多宠家庭：前端带 petId 就写那一只（不带才回退账号里的第一只，兼容老客户端）。
// ⚠️ 标签 vs 宣言，两种字段两种规矩，别混：
//    · tags（TA 的小标签）＝人格派生物，测试是它更权威的来源 → **每次测完就更新**（重测完名片标签要跟着变）。
//      只有测试结果自己没带标签时才保留旧的，绝不把标签清空。
//    · declaration（一句悄悄话）＝用户自己一个字一个字写的 → **只在还空着时才填，写过就一个字不动**。
import { ensureReady } from '../lib/init.js';
import { optionalAuth } from '../lib/auth.js';
import { getPetById, getPetByOwner } from '../lib/pets.js';
import { checkTexts } from '../lib/wechat-sec.js';
import { sql } from '../lib/db.js';
import { corsPreflight, json, error, readJson } from '../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  try {
    await ensureReady();
    const user = await optionalAuth(req);
    if (!user || !user.userId) return json(res, 200, { ok: false, reason: 'anonymous' });

    const body = await readJson(req);
    const p = body.persona || {};
    const petId = String(body.petId || '').trim();

    // 内容安全：宣言/标签/名为用户可见文本，命中 risky 即不落库
    const tags = Array.isArray(p.tags) ? p.tags : [];
    const sec = await checkTexts([p.name, p.tagline, p.quote, p.manifesto, ...tags], { openid: user.openid, scene: 1, req });
    if (!sec.pass) return json(res, 200, { ok: false, reason: 'content_blocked' });

    // 写哪一只：带了 petId 就写那只（多宠家庭测第二只不再写错宠物），且必须是自己的宠物。
    //   petId 查不到 / 不是这个账号的（宠物转移走了、删过宠但客户端本地 id 还留着）→ **不能什么都不写**：
    //   降级回落到账号里的第一只（＝这次改动前的老行为，绝不比以前差），并在响应里标明真正写到了哪只，
    //   前端据此把本地那份也对齐（见 quiz.savePersona）。静默失败会让用户换台设备后性格永远是旧的。
    let pet = null;
    let fellBack = false;
    if (petId) {
      pet = await getPetById(petId);
      if (!pet || String(pet.ownerId) !== String(user.userId)) { pet = null; fellBack = true; }
    }
    if (!pet) pet = await getPetByOwner(user.userId);
    if (!pet) return json(res, 200, { ok: false, reason: 'no_pet' });

    // tags：人格派生物，重测就该跟着变 → 用这次的结果覆盖；结果没带标签才保留旧的（绝不清空成空名片）。
    //   （8 型默认标签只存在于小程序端 utils/personas.js），所以由客户端把「上一型的默认标签」
    //   一起传上来当判据 —— 库里现有的 tags 与上一型默认**逐个相同**才算「没动过」，才允许覆盖；
    //   只要加过 / 删过 / 自己写过一个，就是他挑的，保留。
    //   老客户端不传这个字段 → 拿不到判据 → 维持「测完就更新」的老口径（绝不比以前差）。
    // declaration：用户自己写的悄悄话 → 只在还空着时才用人格金句填，写过一个字都不动。
    const prevDefault = Array.isArray(body.prevDefaultTags) ? body.prevDefaultTags.map((s) => String(s)) : null;
    const curTags = Array.isArray(pet.tags) ? pet.tags.map((s) => String(s)) : [];
    // 「没动过」= 与上一型默认同一批词（顺序无所谓，只看这批词本身）
    const sameSet = (a, b) => a.length === b.length && a.slice().sort().join(' ') === b.slice().sort().join(' ');
    const handPicked = !!(prevDefault && curTags.length && !sameSet(curTags, prevDefault));
    const nextTags = handPicked ? curTags : (tags.length ? tags : curTags);
    const nextDeclaration = String(pet.declaration || '').trim()
      ? pet.declaration
      : (p.quote || p.manifesto || '');

    await sql`
      UPDATE pets SET
        persona_type = ${p.code || p.type || pet.personaType},
        persona_name = ${p.name || pet.personaName},
        persona_emoji = ${p.emoji || pet.personaEmoji || ''},
        persona_tagline = ${p.tagline || pet.personaTagline || ''},
        persona_match = ${p.match || pet.personaMatch || ''},
        tags = ${JSON.stringify(nextTags)}::jsonb,
        declaration = ${nextDeclaration},
        updated_at = now()
      WHERE id = ${pet.id}
    `;
    // petId 一律回给前端：客户端拿它把本地那份存到同一只名下；fallback 说明「你给的那只不是你的，写到第一只了」。
    const out = { ok: true, petId: pet.id };
    if (fellBack) { out.fallback = 'owner_first'; out.reason = 'pet_not_mine'; }
    return json(res, 200, out);
  } catch (e) {
    return error(res, e);
  }
}
