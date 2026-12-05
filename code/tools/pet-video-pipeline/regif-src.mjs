// 批量把老宠物的安卓版待机换高清（2026-09-30）——出片 worker 的 /regif 只接哪些原料、存到哪里。
//   单独一个小文件：idle-worker.mjs 一 import 就起服务，测不了；这里是纯函数，scripts/test-regif-batch.mjs 直接测。
//
// 🔒 worker 的地址是公开的（没有鉴权，/idle 也一样——那条另报了）。/regif 只做「把我们自己云存储里的一段 webp
//   重压成 gif 再存回去」，不花出片钱；但也不能让它替任何人拉任意网址、往我们的桶里写东西，所以：
//   只认 https + 我们自己的桶（STORAGE_COS_PUBLIC_BASE 或 <bucket>.cos.*）+ 路径在 pets/ 下、以 .webp 结尾。

export function regifSource(src, env = process.env) {
  let u;
  try { u = new URL(String(src || '')); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  const base = String(env.STORAGE_COS_PUBLIC_BASE || '').trim().replace(/\/$/, '');
  const bucket = String(env.STORAGE_COS_BUCKET || '').trim();
  const ours = (base && (u.origin === new URL(base).origin)) || (bucket && u.hostname.startsWith(bucket + '.cos.'));
  if (!ours) return null;
  const key = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!/^pets\/[A-Za-z0-9/_-]+\.webp$/.test(key) || key.includes('..')) return null;
  return { url: u.origin + u.pathname, key, outKey: key.replace(/\.webp$/, '-hq.gif') };
}

export default { regifSource };
