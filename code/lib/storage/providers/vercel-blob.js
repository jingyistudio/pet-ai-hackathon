// 海外市场存储位（Vercel Blob / S3）。【仅海外】
// 由 feature/h5-overseas 伙伴实现；中国线只留接口，调用即抛 501，不影响 local/cos/tos。
// 启用步骤(伙伴)：STORAGE_PROVIDER=vercel-blob + 实现 put/get/del + 填 STORAGE_VERCEL_BLOB_* 。
function notImpl(op) {
  const e = new Error(`storage(vercel-blob).${op}: 海外存储未实现，由 feature/h5-overseas 填充`);
  e.status = 501;
  e.code = 'market_not_implemented';
  return e;
}

export async function put() { throw notImpl('put'); }
export async function get() { throw notImpl('get'); }
export async function del() { throw notImpl('del'); }
export function publicUrl(key) {
  const base = (process.env.STORAGE_VERCEL_BLOB_BASE || '').replace(/\/$/, '');
  if (!base) throw notImpl('publicUrl'); // 未配置不静默返回无效 URL，避免"伪装已就绪"
  return `${base}/${key}`;
}
