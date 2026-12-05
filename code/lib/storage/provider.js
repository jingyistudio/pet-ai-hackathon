// 文件存储适配层（收口）。换存储供应商只改 STORAGE_PROVIDER 配置，不动业务代码。
//   接口: put(key,data)→{key,url} / get(key)→Buffer|null / del(key)→bool / publicUrl(key)→string
//   评估期: STORAGE_PROVIDER=local（本地, 已 gitignore）
//   Phase 4: 选定对象存储后改 STORAGE_PROVIDER=cos|tos + 填对应 STORAGE_* 凭据即切换
// 目的: 生成产物一律走存储(本地/对象存储)，杜绝再进 git；并为上线存储备好接口。
import * as local from './providers/local.js';
import * as cos from './providers/cos.js';
import * as cosCloudrun from './providers/cos-cloudrun.js';
import * as tos from './providers/tos.js';
import * as vercelBlob from './providers/vercel-blob.js';
import { providerFor } from '../market.js';

// 中国市场: cos-cloudrun(云托管自带·免密钥·默认) / cos(永久密钥) / tos / local ｜ 海外: vercel-blob。
// 选择优先级：显式 STORAGE_PROVIDER > 市场默认 providerFor('storage') > local。
// 生产留空时按市场默认(china=cos-cloudrun / overseas=vercel-blob)；评估期 .env.local 显式 STORAGE_PROVIDER=local。
const IMPLS = { local, cos, 'cos-cloudrun': cosCloudrun, tos, 'vercel-blob': vercelBlob };
const NAME = (process.env.STORAGE_PROVIDER || providerFor('storage') || 'local').toLowerCase();
const impl = IMPLS[NAME] || local;

export function activeProvider() { return IMPLS[NAME] ? NAME : 'local'; }

/** 上传：key 为存储内相对路径(如 pets/mimi/avatar.png)。data: Buffer/string。返回 {key,url} */
export function put(key, data, opts = {}) { return impl.put(key, data, opts); }
/** 读取：返回 Buffer 或 null */
export function get(key) { return impl.get(key); }
/** 删除：返回 bool */
export function del(key) { return impl.del(key); }
/** 公网可访问 URL */
export function publicUrl(key) { return impl.publicUrl(key); }
/** 私有对象临时签名 URL（默认 2h）。provider 不支持签名则回退公网 url（local 等评估期）。 */
export function signedUrl(key, opts = {}) {
  return typeof impl.signedUrl === 'function' ? impl.signedUrl(key, opts) : Promise.resolve(impl.publicUrl(key));
}

/** 便捷：从远端 URL 取回并落存储(用于把 AI 生成的临时结果 URL 持久化) */
export async function putFromUrl(key, url, opts = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`putFromUrl 取源失败 HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return put(key, buf, { contentType: r.headers.get('content-type') || opts.contentType, ...opts });
}

export default { activeProvider, put, get, del, publicUrl, signedUrl, putFromUrl };
