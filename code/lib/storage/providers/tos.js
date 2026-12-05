// 火山引擎 TOS 实现位（Phase 4 启用）
// 启用步骤: ① npm i @volcengine/tos-sdk  ② 配 STORAGE_TOS_* 环境变量  ③ STORAGE_PROVIDER=tos
//   STORAGE_TOS_ACCESS_KEY / STORAGE_TOS_SECRET_KEY / STORAGE_TOS_BUCKET / STORAGE_TOS_REGION / STORAGE_TOS_ENDPOINT / STORAGE_TOS_PUBLIC_BASE
// 业务代码不变(接口同 local)。凭据只进环境变量/secrets，绝不入库。
function cfg() {
  return {
    ak: process.env.STORAGE_TOS_ACCESS_KEY,
    sk: process.env.STORAGE_TOS_SECRET_KEY,
    bucket: process.env.STORAGE_TOS_BUCKET,
    region: process.env.STORAGE_TOS_REGION,
    endpoint: process.env.STORAGE_TOS_ENDPOINT,
    base: (process.env.STORAGE_TOS_PUBLIC_BASE || '').replace(/\/$/, ''),
  };
}
async function client() {
  const c = cfg();
  if (!c.ak || !c.bucket) throw new Error('TOS 未配置：Phase 4 填 STORAGE_TOS_* 并 npm i @volcengine/tos-sdk');
  let TOS;
  try { TOS = (await import('@volcengine/tos-sdk')).TosClient; }
  catch { throw new Error('缺少依赖 @volcengine/tos-sdk，请先 npm i @volcengine/tos-sdk'); }
  return { tos: new TOS({ accessKeyId: c.ak, accessKeySecret: c.sk, region: c.region, endpoint: c.endpoint }), c };
}

export async function put(key, data, { contentType } = {}) {
  const { tos, c } = await client();
  await tos.putObject({ bucket: c.bucket, key, body: data, contentType });
  return { key, url: publicUrl(key) };
}
export async function get(key) {
  const { tos, c } = await client();
  try {
    const r = await tos.getObject({ bucket: c.bucket, key });
    return r?.data?.content || (r?.content ?? null);
  } catch { return null; }
}
export async function del(key) {
  const { tos, c } = await client();
  await tos.deleteObject({ bucket: c.bucket, key });
  return true;
}
export function publicUrl(key) { return `${cfg().base}/${key}`; }
