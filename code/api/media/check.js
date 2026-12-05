// api/media/check.js — 图片内容安全「上传即检」查询口（2026-08-04 提审整改）。
//
// 背景：微信审核 3.2 驳回「图片上传功能未在任意发布场景生效 + 未提示用户内容含违规」。
//   微信图片检测(media_check_async)是**异步**的：触发拿 trace_id → 结果几秒后推到
//   api/wechat/sec-callback.js 落库。前端要「当场提示用户」，就必须有个地方把结果查回来。
//
//   GET  /api/media/check?id=<checkId>[,<checkId>...]
//        → { status:'pending'|'pass'|'risky'|'fail'|'skip', items:[{id,status}] }
//        status = 这批里最坏的一个（有 risky/fail 就报它）→ 前端一个判断就够。
//        · pending = 还没等到微信回调，前端继续轮询
//        · pass    = 通过，放行
//        · risky/fail = 命中违规，前端提示用户并拿掉这张图
//        · skip    = 这张不会有回调（检测没能触发），别干等，放行
//
//   POST /api/media/check  { dataUrl, petId? }  → { checkId, status }
//        给「照片还没落到任何业务表」的场景用——主要是**建名片上传正面照**（被驳回的那一页）：
//        选完照片就在后台悄悄送检，用户填名字选性格的几十秒里结果早回来了；点「生成」前若已判违规
//        就拦住，既满足审核要求，也省下违规图白烧的出图钱。
//        原图落 COS 私有 ACL(`pets/_moderation/` 前缀，不公开、不进相册、不改任何宠物字段)，
//        只把后端代理的短时 URL 交给微信抓取 → 隐私红线不破。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import storage from '../../lib/storage/provider.js';
import { privateMediaUrl } from '../../lib/private-media.js';
import { registerAndCheck, getModerationStatus, cleanupSourcePhoto } from '../../lib/moderation.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

// 越坏的排前面：一批图里只要有一张命中，整批就按命中处理。
const SEVERITY = { risky: 4, fail: 3, pending: 2, pass: 1, skip: 0 };
function worst(list) {
  let out = 'skip';
  for (const s of list) if ((SEVERITY[s] ?? 0) > (SEVERITY[out] ?? 0)) out = s;
  return out;
}

function parseDataUrl(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mime: m[1], buffer: Buffer.from(m[2], 'base64') };
}

function extForMime(mime) {
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  return 'jpg';
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureReady();
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      const raw = String((req.query && req.query.id) || '').trim();
      // 逗号分隔支持一次查一组（发动态最多 9 张，一个请求查完，别打 9 个来回）。
      const ids = raw.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
      if (!ids.length) return json(res, 400, { error: 'id required' });
      const items = [];
      for (const id of ids) {
        // 只查自己名下的行：checkId 是 uuid 猜不到，但别人的审核态本就不该给。
        const status = await getModerationStatus(id, auth.userId);
        items.push({ id, status });
        // 结论已出 → 顺手删掉「只为送审而存的原图」（建名片正面照），不平白多留一份用户原图。
        if (status === 'pass' || status === 'skip') await cleanupSourcePhoto(id, auth.userId);
      }
      return json(res, 200, { status: worst(items.map((i) => i.status)), items });
    }

    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

    const body = await readJson(req);
    const dataUrl = body.dataUrl || '';
    if (!dataUrl) return json(res, 400, { error: 'dataUrl required' });
    if (dataUrl.length > 25_000_000) return json(res, 413, { error: 'File too large; compress before upload' });
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return json(res, 400, { error: 'Invalid dataUrl' });

    // ⚠️ key 两条硬约束，改路径前先看懂：
    //   ① 必须落在 `pets/<一段>/` 下 —— private-media.js 的 token 校验只认这个前缀（越权防线）；
    //   ② 必须带 `/private/` 段 —— 桶策略层的公有读按 `*/private/*` 前缀排除，不带这段的对象
    //      即便对象 ACL 设了 private 也可能被桶策略压成公开可读（见 cos-cloudrun.js put 的注释）。
    //      这里存的是用户原图，绝不能公开可读。
    const key = `pets/_moderation/private/${auth.userId}-${Date.now()}.${extForMime(parsed.mime)}`;
    await storage.put(key, parsed.buffer, { contentType: parsed.mime, private: true });

    const r = await registerAndCheck({
      petId: body.petId || null,
      ownerId: auth.userId,
      assetType: 'source_photo',
      blobUrl: key,
      checkUrl: privateMediaUrl(key),
      isPublic: false,
      openid: auth.openid,
      req,
    });
    return json(res, 200, { checkId: r.checkId, status: r.status, reason: r.reason || '' });
  } catch (e) {
    return error(res, e);
  }
}
