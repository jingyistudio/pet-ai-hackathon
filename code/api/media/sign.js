// api/media/sign.js — 把「私域 COS key」换成一条短时可读的展示链接（POST /api/media/sign）。
//
//   为什么需要它（2026-08-09，便便记录要存照片时露出来的缺口）：
//   私密照片在库里存的是 COS key（`pets/<petId>/private/...`），**没有公网直链**；能显示是因为
//   后端用 privateMediaUrl(key) 现签一条短时代理 URL。日记那条路是 GET /api/logs 顺手签好再返回的，
//   但**挂在 pets.profile 里的记录（健康档案 / 便便）走的是 /api/me**——那条路只吐原始 profile，
//   前端拿到的是一串 key，`<image>` 根本渲染不出来。
//   两种解法里选了这个：① 在 /api/me 里给 profile 全量扫描并签名——每次拉个人信息都要遍历+签一堆
//   永远用不到的 URL，纯浪费；② 需要显示时按 key 现换（本文件）。选 ②。
//
//   🔒 越权防线（这是本文件唯一真正要小心的地方）：
//     · 必须登录（requireAuth）；
//     · key 必须形如 `pets/<petId>/private/...`，且 **<petId> 是调用者自己的宠物**（逐个查 owner）；
//       家人一起养（2026-09-30 · 2c）：家人只换得到【这只的健康记录里写着的】那几张（便便照片）。
//       私密日记的照片也在 pets/<petId>/private/ 下、按路径分不出来，所以按「健康记录里有没有这个 key」放行，不按前缀放行；
//     · 一次最多 30 个，防有人拿它当批量签名机。
//   少任何一条，这个接口就等于"帮任何人签任何人的私密照片"——那是把 privateMediaUrl 的
//   bearer 模型直接送人（体检 P0-3 踩过同款：密钥兜底常量让任何人能自签）。
import { requireAuth } from '../../lib/auth.js';
import { ensureReady } from '../../lib/init.js';
import { getPetById } from '../../lib/pets.js';
import { privateMediaUrl } from '../../lib/private-media.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { petRole, healthPhotoKeys, OWNER, FAMILY } from '../../lib/pet-access.js';

const MAX_KEYS = 30;
const KEY_RE = /^pets\/([^/]+)\/private\//;

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);

  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const body = await readJson(req);
    const keys = (Array.isArray(body.keys) ? body.keys : [])
      .map((k) => String(k || '').trim())
      .filter((k) => k && !k.includes('..') && KEY_RE.test(k))
      .slice(0, MAX_KEYS);
    if (!keys.length) return json(res, 200, { urls: {} }, req);

    // 同一只宠物的 key 通常是一批 → 按 petId 分组，一只宠物只查一次归属
    const allowed = new Map(); // petId → (key) => boolean
    const urls = {};
    for (const key of keys) {
      const petId = KEY_RE.exec(key)[1];
      if (!allowed.has(petId)) {
        let test = () => false;
        try {
          const pet = await getPetById(petId);
          const role = await petRole(pet, auth.userId);
          if (role === OWNER) test = () => true;
          else if (role === FAMILY) { const ks = healthPhotoKeys(pet.profile); test = (k) => ks.has(k); }
        } catch (e) { test = () => false; }
        allowed.set(petId, test);
      }
      if (!allowed.get(petId)(key)) continue;   // 不是你的宠物 / 家人要的不是健康记录里的 → 静默跳过（不告诉他这个 key 存不存在）
      const url = privateMediaUrl(key);
      if (url) urls[key] = url;                  // 密钥没配时 privateMediaUrl 返回 '' → 不给链接
    }
    return json(res, 200, { urls }, req);
  } catch (e) {
    return error(res, e);
  }
}
