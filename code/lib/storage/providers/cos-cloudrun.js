// 微信云托管「自带对象存储」实现（§3 B4 首选：腾讯侧·免长期密钥·最省心）。
// 底层是腾讯云 COS，但临时密钥走容器内开放接口 http://api.weixin.qq.com/_/cos/getauth（无需 SecretId/Key）。
//     STORAGE_COS_BUCKET / STORAGE_COS_REGION（默认 ap-shanghai）/ STORAGE_COS_PUBLIC_BASE（可选公开域名）
// 公开读：putObject 带 ACL=public-read，使名片图能被访客/分享直接看到；
//   若桶策略禁止对象 ACL，请在控制台把桶设为「公有读私有写」。
const GETAUTH_URL = 'http://api.weixin.qq.com/_/cos/getauth';

let _cred = null; // { TmpSecretId, TmpSecretKey, Token, ExpiredTime(秒级) }

function cfg() {
  return {
    bucket: process.env.STORAGE_COS_BUCKET,
    region: process.env.STORAGE_COS_REGION || 'ap-shanghai',
    base: (process.env.STORAGE_COS_PUBLIC_BASE || '').replace(/\/$/, ''),
  };
}

async function tmpCred() {
  const now = Math.floor(Date.now() / 1000);
  if (_cred && Number(_cred.ExpiredTime) - 60 > now) return _cred;
  const r = await fetch(GETAUTH_URL, { signal: AbortSignal.timeout(5000) });
  const j = await r.json().catch(() => ({}));
  if (!j.TmpSecretId || !j.TmpSecretKey) {
    throw new Error('云托管自带对象存储取临时密钥失败（须在云托管容器内运行）: ' + JSON.stringify(j).slice(0, 160));
  }
  _cred = j;
  return j;
}

async function client() {
  const c = cfg();
  if (!c.bucket) throw new Error('自带对象存储未配置：填 STORAGE_COS_BUCKET + STORAGE_COS_REGION（控制台 对象存储→存储配置）');
  let COS;
  try { COS = (await import('cos-nodejs-sdk-v5')).default; }
  catch { throw new Error('缺少依赖 cos-nodejs-sdk-v5（容器 Dockerfile 已 --no-save 装入）'); }
  const cos = new COS({
    getAuthorization: async (options, callback) => {
      try {
        const t = await tmpCred();
        callback({ TmpSecretId: t.TmpSecretId, TmpSecretKey: t.TmpSecretKey, SecurityToken: t.Token, ExpiredTime: Number(t.ExpiredTime) });
      } catch (e) { callback(''); }
    },
  });
  return { cos, c };
}

const p = (fn) => new Promise((res, rej) => fn((err, data) => (err ? rej(err) : res(data))));

export async function put(key, data, { contentType, private: isPrivate } = {}) {
  const { cos, c } = await client();
  const base = { Bucket: c.bucket, Region: c.region, Key: key, Body: data, ContentType: contentType };
  if (isPrivate) {
    // 私域内容(如日记真实照片)：对象级 ACL=private，不公开读；访问走 signedUrl(key) 临时签名 URL。
    //   调用方把 key(非公网直链)入库，杜绝「拿 URL 直接打开」。
    try { await p((cb) => cos.putObject({ ...base, ACL: 'private' }, cb)); }
    catch (e) { await p((cb) => cos.putObject(base, cb)); }
    return { key, url: '' };
  }
  try {
    // 优先对象级 public-read（桶允许对象 ACL 时，无需改桶策略即公开可读）
    await p((cb) => cos.putObject({ ...base, ACL: 'public-read' }, cb));
  } catch (e) {
    // 平台托管桶可能禁止对象级 ACL → 去掉 ACL 重试；公开访问改由控制台「公有读私有写」桶策略放开
    await p((cb) => cos.putObject(base, cb));
  }
  return { key, url: publicUrl(key) };
}
// 私有对象临时签名 URL（默认 2 小时）：仅在有效期内可读、过期失效。日记私照展示走它。
// ⚠️ 云托管临时令牌坑（2026-07-06 修）：getObjectUrl(Sign:true) **不能**靠 getAuthorization 回调签 URL
//   —— 预签名需要把临时密钥(TmpSecretId/TmpSecretKey/**SecurityToken**)**直接**传进 COS 实例，
//   否则签出的 URL 缺 token、或干脆签不出(返回空/抛错) → 私照展示一律空白(踩过)。故此处用直传密钥的专用签名实例。
export async function signedUrl(key, { expires = 7200 } = {}) {
  const c = cfg();
  if (!c.bucket) throw new Error('自带对象存储未配置：填 STORAGE_COS_BUCKET + STORAGE_COS_REGION');
  let COS;
  try { COS = (await import('cos-nodejs-sdk-v5')).default; }
  catch { throw new Error('缺少依赖 cos-nodejs-sdk-v5'); }
  const t = await tmpCred();
  const signer = new COS({ SecretId: t.TmpSecretId, SecretKey: t.TmpSecretKey, SecurityToken: t.Token });
  return p((cb) => signer.getObjectUrl({ Bucket: c.bucket, Region: c.region, Key: key, Sign: true, Expires: expires }, cb))
    .then((d) => {
      const url = (d && d.Url) || '';
      // 诊断：私密照片"存进去了但显示不出来"若仍复现，看云托管运行日志这行——空URL说明签名没签出来。
      if (!url) console.error('[cos.signedUrl] 空URL key=' + key + ' d=' + (JSON.stringify(d) || '').slice(0, 160));
      return url;
    })
    .catch((e) => { console.error('[cos.signedUrl] 抛错 key=' + key + ' err=' + (e && e.message)); throw e; });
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
export function publicUrl(key) {
  const c = cfg();
  if (c.base) return `${c.base}/${key}`;
  return `https://${c.bucket}.cos.${c.region}.myqcloud.com/${key}`;
}
