// POST /api/genai/validate · 上传照片识别(是否宠物，生成前校验)
//   body: { imageBase64(data:url) | imageUrl, slot?: 'front'|'side'|'closeup', species? }
//   返回: { valid, slot, subject, confidence, angleMatch, message, rejectReason, model, mock? }
// GET  /api/genai/validate · 探活: { configured }
// 鉴权：POST 必须登录 + 人均限流（每次识别都真调一次 vision 模型 = 真花钱，绝不留匿名口）。
// 市场分流(lib/genai/index.js): china→豆包 vision(国产备案) / overseas→Gemini(伙伴版)
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { validatePhoto, canValidatePhotos } from '../../lib/genai/index.js';
import { ensureSchema } from '../../lib/db.js';
import { requireAuth } from '../../lib/auth.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { warmupRembgService } from '../../lib/image-rembg.js';
import { rememberValidation } from '../../lib/pet-photo-gate.js';

// 一张前端压缩后的宠物照 data:url 正常远小于 8MB；超过直接拒，别把超大 body 读进内存再转手喂给 vision 模型。
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET') return json(res, 200, { configured: canValidatePhotos() });
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  try {
    // 先看 Content-Length 早拒（readJson 会把整个 body 收进内存，判断放到解析之后就晚了）。
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_BODY_BYTES) {
      return json(res, 413, { error: '这张照片太大了，换一张小一点的试试', reason: 'body_too_large' });
    }
    // 🔴 鉴权 + 限流（2026-08-07 提审前体检补）：此前本端点【零防护】——公网任何人都能无限调用豆包
    //   vision 烧钱，余额被刷空会让建宠链路的「正在认识 TA…」全线失败。这是 2026-08-06 给
    //   api/genai/image.js 补防护那一轮的漏网。小程序侧照片识别失败是「放行不阻塞」，
    //   所以这里拒绝(401/429)不会卡住真实用户建宠，只是这张照片少一次识别。
    await ensureSchema(); // requireAuth 按 openid 落库 + 限流表都建在这（幂等，跑过即直接返回）
    const auth = await requireAuth(req);
    // 只按用户限流、不按 IP：云托管 callContainer 进来的请求很可能共用网关出口 IP，
    //   按 IP 限会在高峰把所有人一起限死（而且难排查）。登录已是硬门槛，人均限流足够挡住烧钱。
    await assertRateLimit({ scope: 'genai_validate_user', subject: auth.userId, limit: 20, windowSeconds: 60 });
    await assertRateLimit({ scope: 'genai_validate_user_day', subject: auth.userId, limit: 150, windowSeconds: 86400 });

    // 用户刚选好照片 = 几十秒到几分钟后就要生成：现在就把抠图服务(缩容到 0)叫醒，
    //   生成走到抠图那步时它已经热了，不再撞冷启动超时（修「第一次点生成必失败」的主力一发）。
    warmupRembgService();

    const body = await readJson(req);
    const photo = body.imageBase64 || body.imageUrl || body.photo;
    if (!photo) return json(res, 400, { error: '缺少 imageBase64 / imageUrl' });
    if (String(photo).length > MAX_BODY_BYTES) {
      return json(res, 413, { error: '这张照片太大了，换一张小一点的试试', reason: 'body_too_large' });
    }
    // 不再透传 body.model：用哪个视觉模型由服务端环境变量定，不接受调用方指定（内测期的临时口子已关）。
    const result = await validatePhoto({ photo, species: body.species, slot: body.slot });
    // 记下这张图的判定：几十秒后同一张图去出图时，出图前的闸（lib/pet-photo-gate.js）直接用，不再花一次钱。
    rememberValidation(photo, result);
    return json(res, 200, result);
  } catch (e) { return error(res, e); }
}
