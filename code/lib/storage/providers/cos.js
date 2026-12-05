// 腾讯云 COS 实现位（Phase 4 启用）
// 启用步骤: ① npm i cos-nodejs-sdk-v5  ② 配 STORAGE_COS_* 环境变量  ③ STORAGE_PROVIDER=cos
//   STORAGE_COS_SECRET_ID / STORAGE_COS_SECRET_KEY / STORAGE_COS_BUCKET / STORAGE_COS_REGION / STORAGE_COS_PUBLIC_BASE
// 业务代码不变(接口同 local)。凭据只进环境变量/secrets，绝不入库。
function cfg() {
  return {
    secretId: process.env.STORAGE_COS_SECRET_ID,
    secretKey: process.env.STORAGE_COS_SECRET_KEY,
    bucket: process.env.STORAGE_COS_BUCKET,
    region: process.env.STORAGE_COS_REGION,
    base: (process.env.STORAGE_COS_PUBLIC_BASE || '').replace(/\/$/, ''),
  };
}
async function client() {
  const c = cfg();
  if (!c.secretId || !c.bucket) throw new Error('COS 未配置：Phase 4 填 STORAGE_COS_* 并 npm i cos-nodejs-sdk-v5');
  let COS;
  try { COS = (await import('cos-nodejs-sdk-v5')).default; }
  catch { throw new Error('缺少依赖 cos-nodejs-sdk-v5，请先 npm i cos-nodejs-sdk-v5'); }
  return { cos: new COS({ SecretId: c.secretId, SecretKey: c.secretKey }), c };
}
const p = (fn) => new Promise((res, rej) => fn((err, data) => (err ? rej(err) : res(data))));

export async function put(key, data, { contentType } = {}) {
  const { cos, c } = await client();
  await p((cb) => cos.putObject({ Bucket: c.bucket, Region: c.region, Key: key, Body: data, ContentType: contentType }, cb));
  return { key, url: publicUrl(key) };
}
export async function get(key) {
  const { cos, c } = await client();
  const r = await p((cb) => cos.getObject({ Bucket: c.bucket, Region: c.region, Key: key }, cb)).catch(() => null);
  return r ? r.Body : null;
}
export async function del(key) {
  const { cos, c } = await client();
  await p((cb) => cos.deleteObject({ Bucket: c.bucket, Region: c.region, Key: key }, cb));
  return true;
}
export function publicUrl(key) { return `${cfg().base}/${key}`; }
