import { ensureReady } from '../../lib/init.js';
import { getNfcToken } from '../../lib/pets.js';
import { getPetById } from '../../lib/pets.js';
import { corsPreflight, json, error } from '../../lib/http.js';

// NFC 分享名片卡的短链解析（`/n/:token`）。
//
// ⚠️ 本端点【只服务于主人自己买的 NFC 分享名片卡】。
//    · 领取卡 → 通用二维码进 pages/claim/claim，页面内输领取码，走 /api/pet/claim（不经这里）
//    · 金属身份牌 → 每牌一个 tag_id，走 /api/tag（不经这里）
//    三套凭据不共用端点，越权在结构上不可能发生。
export default async function handler(req, res) {
  corsPreflight(res);
  // 已撤销的卡不能被浏览器/代理缓存重放
  res.setHeader('Cache-Control', 'no-store, private, max-age=0');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const token = (req.query.token || '').trim();
  if (!token) return json(res, 400, { error: 'token required' });

  try {
    await ensureReady();
    const row = await getNfcToken(token);   // 只查 status='active'
    if (!row) return json(res, 404, { error: 'Token not found' });

    const petId = row.pet_id;
    const accept = req.headers.accept || '';

    // 待认领的宠物对外一律不存在（录入完还没被主人领走时，卡可能已在店里）
    if (petId) {
      const pet = await getPetById(petId);
      if (!pet || pet.status === 'provisioned') return json(res, 404, { error: 'Token not found' });
    }

    if (req.method === 'GET' && (accept.includes('application/json') || req.query.format === 'json')) {
      return json(res, 200, { petId: petId || null, tokenType: row.token_type || 'pet_tag' });
    }

    // 还没绑宠物的卡被浏览器(系统相机)扫到 → 引导去微信打开。
    // ⚠️ 绝不能走下面的 302：/p/:petId 只是 vercel.json 的 rewrite，云托管路由表里没有 → 404。
    if (!petId) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Moodmold</title><body style="margin:0;font-family:-apple-system,system-ui,sans-serif;background:#F1E9E6;color:#5b5566;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px"><div><p style="font-size:17px;line-height:1.7;margin:0">请在<strong>微信</strong>里扫一扫这张卡</p></div></body>');
    }

    // 稳定 HTTPS 兜底入口：已生成官方 URL Link 就转交微信。
    const location = row.url_link || `/p/${petId}?source=nfc&token=${encodeURIComponent(token)}`;
    res.writeHead(302, { Location: location });
    return res.end();
  } catch (e) {
    return error(res, e);
  }
}
