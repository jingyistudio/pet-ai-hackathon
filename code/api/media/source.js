// POST /api/media/source · 出图前把源照片(base64 data:url)落对象存储，换成公网 http URL。
// 无需 petId / 鉴权（出图阶段还没有 pet；与 /api/media/upload 不同，那个是给已存在宠物挂素材）。
// 用途：前端「先传图拿 URL，再用 imageUrl 调 /api/genai/image」，避免把大 base64 直喂火山导致请求超时。
// 返回 { url, key }；key 供出图完成后删源图（隐私：用户原始照片不长期留存）。
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { dataUrlToPublicUrl } from '../../lib/storage/source-image.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  try {
    // TODO 生产：与 /api/genai/image 一并加 requireAuth + 限流（防匿名刷桶/刷费用）。
    //   现与 /api/genai/image 同为内测期无鉴权（前端创建流程已过内测码闸门），16MB 体积上限作基础护栏。
    const body = await readJson(req);
    const dataUrl = body.imageBase64 || body.dataUrl || '';
    if (!/^data:[^;]+;base64,/.test(String(dataUrl))) {
      return json(res, 400, { error: '缺少 imageBase64(data:url)' });
    }
    if (dataUrl.length > 16_000_000) return json(res, 413, { error: '图片过大，请压缩后再传' });
    const up = await dataUrlToPublicUrl(dataUrl);
    if (!up) return json(res, 502, { error: '对象存储未就绪或非公网可读（检查 STORAGE_COS_BUCKET / 桶公有读）' });
    return json(res, 200, up); // { url, key }
  } catch (e) { return error(res, e); }
}
