//
// 为什么要有这个：8/19 三笔预约金一直「退款中」。查下来退款只靠微信回调改状态，而回调验签不过时
//   我们回的是 200「ignored」——微信当作送达、不再重发，我们这边也什么都没记下。
//   同一时期「填写发货」告诉微信那一步也是只写 console：页面恒显示「已标记发货」，微信却一直催。
//   「回调到底认没认出来」「发货到底有没有告诉微信」，项目里没有任何人知道。这里只回答这三件：
//     notify     —— 微信回调来了几次、认出几次；没认出的按原因分开数（没钥匙 / 缺头 / 过期 / 签名不对 / 解不开）
//     refundSync —— 主动去问微信「退款退好了没有」问了几次、把几单从「退款中」改对了
//     ship       —— 发货登记 / 测试单报备告诉微信成功几次、失败几次、最后一次失败的错误码
//   判读：notify.hits > 0 而 verified 一直是 0 ＝ 回调全没认出来（多半是 WECHAT_PAY_PUBLIC_KEY_PEM 没配或配错）。
//
//     key     —— 验回调用的那把钥匙「是哪种、指纹前 8 位、是不是填成了我们自己的商户钥匙」：
//     serial  —— 微信回调头 Wechatpay-Serial 是「微信支付公钥 ID」还是「平台证书序列号」、和配的 WECHAT_PAY_PUBLIC_KEY_ID 对不对得上
//     paySync —— 不靠回调的兜底：主动去问微信「这单付了没有」问了几次、改对了几单（打开订单 / 每天的定时任务）
//
// ⚠️ 本文件只 import node:crypto（内置、同步）：/healthz 要同步返回、绝不碰 DB（同 lib/cron-stats.js）。
// ⚠️ 只存计数和微信错误码，不存单号、openid、金额。内存计数，容器重启清零。
// 🔴 钥匙诊断只给「种类 + 公钥指纹前 8 位 + 几个是 / 否」，钥匙内容一个字都不出这个文件（私钥只用来推公钥做比对）。
import crypto from 'node:crypto';

const s = {
  notify: { hits: 0, verified: 0, paid: 0, refund: 0, other: 0, bad: {}, lastBadAt: null },
  refundSync: { runs: 0, checked: 0, fixed: 0, errors: 0, lastAt: null },
  ship: { ok: 0, fail: 0, lastErr: null, lastAt: null },
  serial: { pubKeyId: 0, cert: 0, none: 0, idMatch: 0, idMismatch: 0, last: null, lastMatch: null, lastAt: null },
  paySync: { runs: 0, checked: 0, fixed: 0, errors: 0, lastAt: null },
};

// 回调头里的 Wechatpay-Serial：kind＝'pub_key_id'（PUB_KEY_ID_ 开头＝微信支付公钥）/ 'cert'（平台证书序列号）/ 'none'（没带）；
//   match＝和配的 WECHAT_PAY_PUBLIC_KEY_ID 一样不一样（没配 ID / 不是公钥 ID 时为 null）。只存种类和是否一致，不存序列号本身。
export function noteNotifySerial(kind, match) {
  const x = s.serial;
  const k = kind === 'pub_key_id' ? 'pubKeyId' : (kind === 'cert' ? 'cert' : 'none');
  x[k] += 1;
  if (match === true) x.idMatch += 1;
  if (match === false) x.idMismatch += 1;
  x.last = kind === 'pub_key_id' || kind === 'cert' ? kind : 'none';
  x.lastMatch = match === true || match === false ? match : null;
  x.lastAt = new Date().toISOString();
}

// kind：'run'（问了一单）/ 'checked'（问到了结果）/ 'fixed'（一单被改成了已付 / 尾款已付）/ 'error'（没问通）
export function notePaySync(kind) {
  const r = s.paySync;
  if (kind === 'run') { r.runs += 1; r.lastAt = new Date().toISOString(); return; }
  if (kind === 'checked') { r.checked += 1; return; }
  if (kind === 'fixed') { r.fixed += 1; return; }
  if (kind === 'error') { r.errors += 1; }
}

// 同 lib/wxpay-h5.js normalizePem（这里不 import 它：那边会拉进别的模块，/healthz 要轻）。
function normPem(raw) {
  const t = String(raw || '').trim().replace(/\\n/g, '\n');
  const m = t.match(/-----BEGIN ([A-Z0-9 ]+?)-----([\s\S]*?)-----END \1-----/);
  if (!m) return t;
  const body = (m[2].match(/[A-Za-z0-9+/=]/g) || []).join('');
  return `-----BEGIN ${m[1].trim()}-----\n${(body.match(/.{1,64}/g) || []).join('\n')}\n-----END ${m[1].trim()}-----\n`;
}
function spkiDer(pem) {
  return crypto.createPublicKey(normPem(pem)).export({ type: 'spki', format: 'der' });
}

// 验回调用的钥匙（WECHAT_PAY_PUBLIC_KEY_PEM）诊断。环境变量在容器里不会变，按输入缓存，变了才重算。
//   type          PEM 第一行写的种类：'PUBLIC KEY'（对：微信支付公钥 pub_key.pem）/ 'CERTIFICATE'（多半是商户 API 证书 apiclient_cert.pem）/
//                 'PRIVATE KEY'（私钥，填错了）/ 'none'（没配）/ 'not_pem'（不是 PEM）
//   parse         'ok' / 'bad'（解析不了＝贴进去时坏了）
//   fp            公钥 SHA-256 指纹前 8 位（证书 / 私钥都先推出公钥再算）：拿去和本机 pub_key.pem 算出来的比，一样＝对
//   sameAsMerchant 是不是和我们自己的商户私钥（WECHAT_PAY_PRIVATE_KEY_PEM）是一对——true＝填成了自己的证书 / 钥匙，微信的签名永远验不过
//   idSet / idLooksRight  WECHAT_PAY_PUBLIC_KEY_ID 配没配、是不是 PUB_KEY_ID_ 开头
//   apiV3Len / apiV3TrimmedLen  解开回调用的 APIv3 密钥（WECHAT_PAY_API_V3_KEY）存的长度 / 去掉前后空白后的长度——
//                 应该都是 32；两个数不一样＝贴的时候带了空格或换行（代码已经会去掉）；去空白后也不是 32＝贴错了。只给长度。
let keyCache = null;
export function keyDiag() {
  const pem = process.env.WECHAT_PAY_PUBLIC_KEY_PEM || '';
  const priv = process.env.WECHAT_PAY_PRIVATE_KEY_PEM || '';
  const id = String(process.env.WECHAT_PAY_PUBLIC_KEY_ID || '').trim();
  const v3 = String(process.env.WECHAT_PAY_API_V3_KEY || '');
  const sig = pem.length + ':' + priv.length + ':' + id + ':' + v3.length;
  if (keyCache && keyCache.sig === sig && keyCache.pem === pem && keyCache.priv === priv && keyCache.v3 === v3) return keyCache.out;
  const out = { type: 'none', parse: null, fp: null, sameAsMerchant: null, idSet: !!id, idLooksRight: /^PUB_KEY_ID_/.test(id),
    apiV3Len: Buffer.byteLength(v3, 'utf8'), apiV3TrimmedLen: Buffer.byteLength(v3.trim(), 'utf8') };
  if (pem) {
    const head = String(pem).trim().replace(/\\n/g, '\n').match(/-----BEGIN ([A-Z0-9 ]+?)-----/);
    out.type = head ? head[1].trim() : 'not_pem';
    try {
      const der = spkiDer(pem);
      out.parse = 'ok';
      out.fp = crypto.createHash('sha256').update(der).digest('hex').slice(0, 8);
      if (priv) {
        try { out.sameAsMerchant = Buffer.compare(der, spkiDer(priv)) === 0; } catch (e) { out.sameAsMerchant = null; }
      }
    } catch (e) {
      out.parse = 'bad';
    }
  }
  keyCache = { sig, pem, priv, v3, out };
  return out;
}

// kind：'verified' | 'paid' | 'refund' | 'other'，或没认出来的原因（'no_key' / 'no_headers' / 'stale' / 'bad_sig' / 'bad_payload' / 'decrypt'）。
export function noteNotify(kind) {
  const n = s.notify;
  if (kind === 'hit') { n.hits += 1; return; }
  if (kind === 'verified' || kind === 'paid' || kind === 'refund' || kind === 'other') { n[kind] += 1; return; }
  const k = String(kind || 'unknown').slice(0, 24);
  if (Object.keys(n.bad).length < 12 || n.bad[k]) n.bad[k] = (n.bad[k] || 0) + 1;
  n.lastBadAt = new Date().toISOString();
}

// kind：'run'（问了一单）/ 'checked'（问到一笔退款的结果）/ 'fixed'（一单被改成了已退款或退款失败）/ 'error'（没问通）
export function noteRefundSync(kind) {
  const r = s.refundSync;
  if (kind === 'run') { r.runs += 1; r.lastAt = new Date().toISOString(); return; }
  if (kind === 'checked') { r.checked += 1; return; }
  if (kind === 'fixed') { r.fixed += 1; return; }
  if (kind === 'error') { r.errors += 1; }
}

// result：uploadShippingInfo / reportSpecialOrder 的返回值 { ok, errcode }
export function noteShip(result) {
  const x = s.ship;
  x.lastAt = new Date().toISOString();
  if (result && result.ok) { x.ok += 1; return; }
  x.fail += 1;
  x.lastErr = result && (result.errcode != null ? result.errcode : (result.reason || 'unknown'));
}

export function payStats() {
  let key;
  try { key = Object.assign({}, keyDiag()); } catch (e) { key = { type: 'error' }; }
  return {
    notify: Object.assign({}, s.notify, { bad: Object.assign({}, s.notify.bad) }),
    key,
    serial: Object.assign({}, s.serial),
    paySync: Object.assign({}, s.paySync),
    refundSync: Object.assign({}, s.refundSync),
    ship: Object.assign({}, s.ship),
  };
}

export default { noteNotify, noteNotifySerial, notePaySync, noteRefundSync, noteShip, payStats, keyDiag };
