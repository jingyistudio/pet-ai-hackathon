// 出图源图：把用户上传的 base64 data:URL 落对象存储，换成【公网可取的 http URL】给火山图生图用。
// 由 /api/media/source（前端先传图）与 /api/genai/image（兜底）共用，避免重复实现。
//
// 为什么不直接把 base64 喂火山：大 payload + 出图十几秒 → 整条请求易超时（真机实测主因）。
// 先落存储换 URL，出图请求体就只剩一个短 URL，又快又稳。
//
// 安全自检：仅当换得【公网 https 且匿名 HEAD 200 可取】的 URL 才返回；否则（桶未配 / 私有读 / 本地存储）
// 给火山一个取不到的 URL 反而比直传 base64 更糟 → 删掉刚传的对象并返回 null，让调用方回退原 base64。
import storage from './provider.js';
import { fetchWithTimeout } from '../fetch-timeout.js';

export async function dataUrlToPublicUrl(dataUrl) {
  const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  const contentType = m[1] || 'image/jpeg';
  const buf = Buffer.from(m[2], 'base64');
  const ext = /png/i.test(contentType) ? 'png' : /webp/i.test(contentType) ? 'webp' : 'jpg';
  const key = `genai/src/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { url } = await storage.put(key, buf, { contentType });
  if (!/^https:\/\//i.test(url || '')) return null; // 本地/私网 URL 火山取不到 → 回退 base64
  try {
    const head = await fetchWithTimeout(url, { method: 'HEAD' }, 8000);
    if (!head.ok) { try { await storage.del(key); } catch (e2) {} return null; } // 私有读等 → 删掉并回退
  } catch (e) { try { await storage.del(key); } catch (e2) {} return null; } // 自检超时/出网不通 → 删掉已传对象(防孤儿)并回退 base64
  return { url, key };
}

export default { dataUrlToPublicUrl };
