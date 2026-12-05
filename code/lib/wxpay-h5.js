import crypto from 'crypto';
import { clientIp } from './http.js';
import { fetchWithTimeout } from './fetch-timeout.js';

function configured() {
  return !!(
    process.env.WECHAT_APP_ID &&
    process.env.WECHAT_MCH_ID &&
    process.env.WECHAT_PAY_API_V3_KEY &&
    process.env.WECHAT_PAY_SERIAL &&
    process.env.WECHAT_PAY_PRIVATE_KEY_PEM
  );
}

// 微信账单上显示的那一行。预约金单标明「预约金」，全款单就写商品名。
function payDescription(order) {
  const snap = (order && order.productSnapshot) || {};
  const name = snap.name || 'Moodmold';
  return snap.payType === 'deposit' ? `${name} 预约金` : `${name}`;
}

export function isWechatPayConfigured() {
  return configured();
}

// 把可能被环境变量「压成一行 / 丢了换行 / 用 \n 转义」的 PEM 规范化成标准多行 PEM。
// 根治 1E08010C:DECODER routines::unsupported（私钥/证书贴进云托管时换行丢失导致解析失败）。
function normalizePem(raw) {
  if (!raw) return raw;
  const s = String(raw).trim().replace(/\\n/g, '\n'); // 先还原转义换行
  const m = s.match(/-----BEGIN ([A-Z0-9 ]+?)-----([\s\S]*?)-----END \1-----/);
  if (!m) return s; // 不是 PEM 就原样返回
  const label = m[1].trim();
  const body = (m[2].match(/[A-Za-z0-9+/=]/g) || []).join('');     // 只留 base64 字符
  const wrapped = (body.match(/.{1,64}/g) || []).join('\n');        // 每 64 字符换行
  return `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----\n`;
}

function getPrivateKey() {
  return normalizePem(process.env.WECHAT_PAY_PRIVATE_KEY_PEM || '');
}

function signRequest(method, urlPath, timestamp, nonce, body) {
  const message = `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(message);
  signer.end();
  return signer.sign(getPrivateKey(), 'base64');
}

function authHeader(method, urlPath, body) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = signRequest(method, urlPath, timestamp, nonce, body);
  const mchid = process.env.WECHAT_MCH_ID;
  const serial = process.env.WECHAT_PAY_SERIAL;
  return `WECHATPAY2-SHA256-RSA2048 mchid="${mchid}",nonce_str="${nonce}",signature="${signature}",timestamp="${timestamp}",serial_no="${serial}"`;
}

export async function createWechatH5Payment(order, req) {
  if (!configured()) {
    const err = new Error('WeChat Pay not configured');
    err.status = 503;
    throw err;
  }

  const notifyUrl = process.env.WECHAT_PAY_NOTIFY_URL
    || 'https://your-service.example.com/api/orders/webhook-wechat';
  const bodyObj = {
    appid: process.env.WECHAT_APP_ID,
    mchid: process.env.WECHAT_MCH_ID,
    // 这行会原样出现在用户的微信支付账单里。原来写死「… 预约金」是手办预约金时代的残留，
    // 2026-08-10 起商城全部是全款商品，再写「预约金」＝账单上对用户撒谎。与下方 JSAPI 分支保持一致。
    // 这行原样出现在用户的微信支付账单里。预约金单必须写明「预约金」——否则账单上只有商品名 +
    // 一个远低于标价的金额（手办 ¥399 却扣 ¥99），用户对账时会以为被少收/乱收。
    description: payDescription(order),
    out_trade_no: order.orderNo,
    notify_url: notifyUrl,
    amount: { total: order.amountTotalCents, currency: 'CNY' },
    scene_info: {
      payer_client_ip: clientIp(req),
      h5_info: { type: 'Wap' },
    },
  };
  const body = JSON.stringify(bodyObj);
  const urlPath = '/v3/pay/transactions/h5';
  const res = await fetch(`https://api.mch.weixin.qq.com${urlPath}`, {
    signal: AbortSignal.timeout(15000), // 2026-09-30 超时（支付 / 退款查询）
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: authHeader('POST', urlPath, body),
    },
    body,
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data.message || 'WeChat Pay failed');
    err.status = 502;
    throw err;
  }
  return { url: data.h5_url };
}

// 小程序支付（JSAPI）：拿 prepay_id → 二次签名给前端 wx.requestPayment。
// payer.openid 必传（微信网关注入的 x-wx-openid，调用方传入）。
// opts 用于「同一张订单的第二笔支付」＝尾款（2026-08-19）：
//   微信要求 out_trade_no 全局唯一，同一个单号不能付两次，所以尾款必须用自己的商户单号
//   （`<订单号>B`，见 lib/payments.js balanceOutTradeNo）与自己的金额、自己的账单描述。
//   不传 opts 时行为与从前完全一致（付订单本身/预约金）。
export async function createWechatJsapiPayment(order, openid, req, opts = {}) {
  if (!configured()) {
    const err = new Error('WeChat Pay not configured');
    err.status = 503;
    throw err;
  }
  if (!openid) {
    const err = new Error('openid required for JSAPI payment');
    err.status = 400;
    throw err;
  }
  const appid = process.env.WECHAT_APP_ID;
  const notifyUrl = process.env.WECHAT_PAY_NOTIFY_URL
    || 'https://your-service.example.com/api/orders/webhook-wechat';
  const bodyObj = {
    appid,
    mchid: process.env.WECHAT_MCH_ID,
    // 这行原样出现在用户的微信支付账单里。预约金单必须写明「预约金」——否则账单上只有商品名 +
    // 一个远低于标价的金额（手办 ¥399 却扣 ¥99），用户对账时会以为被少收/乱收。
    description: opts.description || payDescription(order),
    out_trade_no: opts.outTradeNo || order.orderNo,
    notify_url: notifyUrl,
    amount: { total: opts.amountCents != null ? Math.round(opts.amountCents) : order.amountTotalCents, currency: 'CNY' },
    payer: { openid },
  };
  const body = JSON.stringify(bodyObj);
  const urlPath = '/v3/pay/transactions/jsapi';
  const res = await fetch(`https://api.mch.weixin.qq.com${urlPath}`, {
    signal: AbortSignal.timeout(15000), // 2026-09-30 超时（支付 / 退款查询）
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: authHeader('POST', urlPath, body),
    },
    body,
  });
  const data = await res.json();
  if (!res.ok || !data.prepay_id) {
    const err = new Error(data.message || 'WeChat JSAPI prepay failed');
    err.status = 502;
    throw err;
  }
  // 二次签名（给 wx.requestPayment）：message = appid\n时间戳\n随机串\npackage\n
  const timeStamp = Math.floor(Date.now() / 1000).toString();
  const nonceStr = crypto.randomBytes(16).toString('hex');
  const pkg = `prepay_id=${data.prepay_id}`;
  const signMsg = `${appid}\n${timeStamp}\n${nonceStr}\n${pkg}\n`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signMsg);
  signer.end();
  const paySign = signer.sign(getPrivateKey(), 'base64');
  return { payParams: { timeStamp, nonceStr, package: pkg, signType: 'RSA', paySign } };
}

// 查单（server→server，权威）：前端支付成功后用它确认真实 trade_state，比回调更及时可靠。
export async function queryWechatOrder(orderNo) {
  if (!configured()) {
    const err = new Error('WeChat Pay not configured');
    err.status = 503;
    throw err;
  }
  const mchid = process.env.WECHAT_MCH_ID;
  const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}?mchid=${encodeURIComponent(mchid)}`;
  const res = await fetch(`https://api.mch.weixin.qq.com${urlPath}`, {
    signal: AbortSignal.timeout(15000), // 2026-09-30 超时（支付 / 退款查询）
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: authHeader('GET', urlPath, ''),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || 'WeChat query failed');
    err.status = 502;
    err.code = data.code || '';     // ORDER_NOT_EXIST 等：调用方据此分「微信那边没这单」和「真没问通」
    err.httpStatus = res.status;
    throw err;
  }
  // { trade_state, transaction_id, out_trade_no, amount:{ total } }
  return data;
}

// 回调验签 + 解密（支付/退款回调共用底层）。fail-closed：任一步不过一律 ok:false。
// 验签用「微信支付平台公钥」(WECHAT_PAY_PUBLIC_KEY_PEM)；未配则无法验签。
// 只做「验签 + 解密」，不判断具体业务字段（trade_state / refund_status 由调用方判断）。
//   认不出来也照样回微信 200，于是 8/19 三笔退款在我们这边永远停在「退款中」，外面一点迹象都没有。
//   现在带回「是哪一步没过」，reason 只会是下面几个固定词（拿去 lib/pay-stats.js 计数），不含任何回调内容。
//   · PUB_KEY_ID_ 开头＝微信用「微信支付公钥」签的（我们商户号 2026-06 开户就是公钥模式）→ 用 WECHAT_PAY_PUBLIC_KEY_PEM 验，
//     并核对 WECHAT_PAY_PUBLIC_KEY_ID：验不过且 ID 也对不上 → 'serial_mismatch'（多半是钥匙 / ID 填错了）；
//   · 别的序列号＝平台证书签的（我们没有平台证书）→ 照样试一下，验不过 → 'cert_serial'，单独数，不混进 bad_sig；
//   · 签名本身是唯一权威：验过了就算数，ID 对不上只记进诊断（/healthz 的 pay.serial）。
//   另外带回 serialKind / idMatch 给调用方计数（只是种类和是否一致，不是序列号本身）。
export function decodeWechatNotify(req, rawBody) {
  const h = (req && req.headers) || {};
  const serial = String(h['wechatpay-serial'] || h['Wechatpay-Serial'] || '').trim();
  const serialKind = !serial ? 'none' : (/^PUB_KEY_ID_/.test(serial) ? 'pub_key_id' : 'cert');
  const cfgId = String(process.env.WECHAT_PAY_PUBLIC_KEY_ID || '').trim();
  const idMatch = serialKind === 'pub_key_id' && cfgId ? serial === cfgId : null;
  const tagged = (r) => Object.assign(r, { serialKind, idMatch });

  const apiV3Key = process.env.WECHAT_PAY_API_V3_KEY;
  const pubPem = process.env.WECHAT_PAY_PUBLIC_KEY_PEM;
  if (!apiV3Key || !pubPem) return tagged({ ok: false, reason: 'no_key' });
  if (!rawBody) return tagged({ ok: false, reason: 'bad_payload' });

  const ts = h['wechatpay-timestamp'] || h['Wechatpay-Timestamp'];
  const nonce = h['wechatpay-nonce'] || h['Wechatpay-Nonce'];
  const signature = h['wechatpay-signature'] || h['Wechatpay-Signature'];
  if (!ts || !nonce || !signature) return tagged({ ok: false, reason: 'no_headers' });

  // 防重放：时间戳须在 5 分钟内
  if (Math.abs(Math.floor(Date.now() / 1000) - parseInt(ts, 10)) > 300) return tagged({ ok: false, reason: 'stale' });

  // ① 验签：message = 时间戳\n随机串\n报文主体\n，用平台公钥 RSA-SHA256 验
  let sigOk = false;
  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${ts}\n${nonce}\n${rawBody}\n`);
    verifier.end();
    sigOk = verifier.verify(normalizePem(pubPem), signature, 'base64');
  } catch (e) {
    return tagged({ ok: false, reason: 'bad_key' }); // 公钥串本身解析不了（贴进环境变量时坏了）
  }
  if (!sigOk) {
    if (serialKind === 'cert') return tagged({ ok: false, reason: 'cert_serial' });
    if (idMatch === false) return tagged({ ok: false, reason: 'serial_mismatch' });
    return tagged({ ok: false, reason: 'bad_sig' });
  }

  // ② AES-256-GCM 解密 resource（key=APIv3Key，iv=nonce，aad=associated_data）
  // 2026-10-15（v124 换对公钥后验签过了、卡在这一步 decrypt）：
  //   · APIv3 密钥先去掉前后空白再用——贴进云托管时多一个空格 / 换行，长度就不是 32，原来直接当错；
  //   · 失败分开记：密钥长度不对＝decrypt_keylen（多半是贴的时候带了别的字）、解不开＝decrypt_tag（和商户平台设的那串对不上）、
  //     解开了但不是 JSON＝bad_payload。/healthz pay.key 里还有 apiV3Len / apiV3TrimmedLen（只给长度）。
  let payload;
  try { payload = JSON.parse(rawBody); } catch (e) { return tagged({ ok: false, reason: 'bad_payload' }); }
  const r = payload && payload.resource;
  if (!r || !r.ciphertext || !r.nonce) return tagged({ ok: false, reason: 'bad_payload' });
  const key = Buffer.from(String(apiV3Key).trim(), 'utf8');
  if (key.length !== 32) return tagged({ ok: false, reason: 'decrypt_keylen' });
  let plaintext;
  try {
    const iv = Buffer.from(r.nonce, 'utf8');
    const cipherBuf = Buffer.from(r.ciphertext, 'base64');
    const authTag = cipherBuf.slice(cipherBuf.length - 16);
    const dataBuf = cipherBuf.slice(0, cipherBuf.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    if (r.associated_data) decipher.setAAD(Buffer.from(r.associated_data, 'utf8'));
    plaintext = Buffer.concat([decipher.update(dataBuf), decipher.final()]).toString('utf8');
  } catch (e) {
    return tagged({ ok: false, reason: 'decrypt_tag' });
  }
  try {
    return tagged({ ok: true, eventType: payload.event_type, obj: JSON.parse(plaintext) });
  } catch (e) {
    return tagged({ ok: false, reason: 'bad_payload' });
  }
}

function decryptWechatNotifyResource(req, rawBody) {
  const d = decodeWechatNotify(req, rawBody);
  return d.ok ? { eventType: d.eventType, obj: d.obj } : null;
}

// 支付成功回调：验签+解密+校验业务字段全过才返回，任一步不过 → null（绝不把伪造回调当已付）。
export function verifyWechatNotify(req, rawBody) {
  const dec = decryptWechatNotifyResource(req, rawBody);
  if (!dec) return null;
  const obj = dec.obj;
  if (obj.trade_state !== 'SUCCESS') return null;
  // 硬化：商户号 / 币种必须匹配本商户本币
  if (obj.mchid && obj.mchid !== process.env.WECHAT_MCH_ID) return null;
  if (obj.amount && obj.amount.currency && obj.amount.currency !== 'CNY') return null;
  return { out_trade_no: obj.out_trade_no, transaction_id: obj.transaction_id, amount: obj.amount, payer: obj.payer };
}

// 退款成功回调：同一 notify_url 会收到退款事件（event_type=REFUND.SUCCESS），字段形状不同(refund_status非trade_state)。
export function verifyWechatRefundNotify(req, rawBody) {
  const dec = decryptWechatNotifyResource(req, rawBody);
  if (!dec) return null;
  const obj = dec.obj;
  if (obj.refund_status !== 'SUCCESS') return null;
  if (obj.mchid && obj.mchid !== process.env.WECHAT_MCH_ID) return null;
  return { out_trade_no: obj.out_trade_no, out_refund_no: obj.out_refund_no, refund_id: obj.refund_id, amount: obj.amount };
}

// 退款申请（微信 V3 /v3/refund/domestic/refunds）。金额一律由调用方从订单权威金额取。
//   要各退各的，所以 outTradeNo / totalCents 可由调用方指定；不传＝老行为（订单号 + 订单金额）。
// out_refund_no 由调用方生成并传入（须幂等复用同一笔重试，避免网络失败重试时生成两笔退款单）。
// 返回微信原始响应：{ refund_id, status: 'SUCCESS'|'PROCESSING'|'ABNORMAL'|'CLOSED', ... } 或抛错（网络/参数错误）。
export async function refundWechatOrder(order, { amountCents, reason, outRefundNo, outTradeNo, totalCents }) {
  if (!configured()) {
    const err = new Error('WeChat Pay not configured');
    err.status = 503;
    throw err;
  }
  const notifyUrl = process.env.WECHAT_PAY_NOTIFY_URL
    || 'https://your-service.example.com/api/orders/webhook-wechat';
  const bodyObj = {
    out_trade_no: outTradeNo || order.orderNo,
    out_refund_no: outRefundNo,
    reason: (reason || '用户申请退款').slice(0, 80),
    notify_url: notifyUrl,
    amount: {
      refund: amountCents,
      total: totalCents != null ? totalCents : order.amountTotalCents,
      currency: 'CNY',
    },
  };
  const body = JSON.stringify(bodyObj);
  const urlPath = '/v3/refund/domestic/refunds';
  const res = await fetchWithTimeout(`https://api.mch.weixin.qq.com${urlPath}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: authHeader('POST', urlPath, body),
    },
    body,
  }, 15000); // 超时＝不确定微信收没收到 → 调用方按「结果不确定」处理，不回退（见下）
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || 'WeChat refund failed');
    err.status = 502;
    err.wechatData = data;
    err.code = data.code || '';
    err.httpStatus = res.status;
    // 4xx=微信明确拒绝（参数/金额/状态错），此时微信【确定没有】创建退款单 → 调用方可安全回退订单态、允许重试。
    // 5xx/网络异常=不确定微信是否已受理 → 调用方【不可】回退（防「钱已退却把订单标回可付」的对账漏洞）。
    err.wechatRejected = res.status >= 400 && res.status < 500;
    throw err;
  }
  return data; // { refund_id, out_refund_no, status, ... }
}

// 为什么必须有：退款申请微信多半先回 PROCESSING，原来只靠退款回调改成「已退款」；回调丢一次
//   （验签公钥没配 / 通知地址被挡 / 我们回错了码），这单就永远停在「退款中」——8/19 三笔预约金就是这样。
//   官方建议提交后每隔 1 分钟查一次。
// 返回微信原样 { status: SUCCESS|CLOSED|PROCESSING|ABNORMAL, refund_id, success_time, user_received_account, amount }；
// 微信说「没有这笔退款」（申请根本没送到）→ { status: 'NOT_EXISTS' }，调用方可以放心让人重新发起。
export async function queryWechatRefund(outRefundNo) {
  if (!configured()) {
    const err = new Error('WeChat Pay not configured');
    err.status = 503;
    throw err;
  }
  const urlPath = `/v3/refund/domestic/refunds/${encodeURIComponent(outRefundNo)}`;
  const res = await fetchWithTimeout(`https://api.mch.weixin.qq.com${urlPath}`, {
    method: 'GET',
    headers: { Accept: 'application/json', Authorization: authHeader('GET', urlPath, '') },
  }, 10000);
  const data = await res.json().catch(() => ({}));
  if (res.status === 404 || data.code === 'RESOURCE_NOT_EXISTS') return { status: 'NOT_EXISTS', code: 'RESOURCE_NOT_EXISTS' };
  if (!res.ok) {
    const err = new Error(data.message || 'WeChat refund query failed');
    err.status = 502;
    err.code = data.code || '';
    err.httpStatus = res.status;
    throw err;
  }
  return data;
}

//   还能再付 2 小时——付进来的钱会落到一张「已取消」的单上，谁都对不上账。关单后微信直接拒付。
// 204＝成功；已支付会回 ORDERPAID。**从不抛错**，调用方按 ok 决定。
export async function closeWechatOrder(outTradeNo) {
  if (!configured()) return { ok: false, code: 'NOT_CONFIGURED' };
  const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}/close`;
  const body = JSON.stringify({ mchid: process.env.WECHAT_MCH_ID });
  try {
    const res = await fetchWithTimeout(`https://api.mch.weixin.qq.com${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: authHeader('POST', urlPath, body),
      },
      body,
    }, 10000);
    if (res.status === 204 || res.ok) return { ok: true };
    const data = await res.json().catch(() => ({}));
    return { ok: false, code: data.code || '', message: data.message || '', httpStatus: res.status };
  } catch (e) {
    return { ok: false, code: 'NETWORK', message: String((e && e.message) || e) };
  }
}

function getBaseUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'your-app.example.com';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}
