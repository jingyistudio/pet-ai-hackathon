import crypto from 'crypto';
import { clientIp } from './http.js';

function configured() {
  return !!(
    process.env.ALIPAY_APP_ID &&
    process.env.ALIPAY_PRIVATE_KEY_PEM
  );
}

export function isAlipayConfigured() {
  return configured();
}

function getPrivateKey() {
  const pem = process.env.ALIPAY_PRIVATE_KEY_PEM || '';
  return pem.includes('\\n') ? pem.replace(/\\n/g, '\n') : pem;
}

function signParams(params) {
  const sorted = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(sorted);
  signer.end();
  return signer.sign(getPrivateKey(), 'base64');
}

function getBaseUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'your-app.example.com';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}

export async function createAlipayWapPayment(order, req) {
  if (!configured()) {
    const err = new Error('Alipay not configured');
    err.status = 503;
    throw err;
  }

  const base = getBaseUrl(req);
  const notifyUrl = process.env.ALIPAY_NOTIFY_URL || `${base}/api/orders/webhook-alipay`;
  const returnUrl = process.env.ALIPAY_RETURN_URL
    || `${base}/moodmold.html?pay_return=${encodeURIComponent(order.id)}`;

  const bizContent = {
    out_trade_no: order.orderNo,
    total_amount: (order.amountTotalCents / 100).toFixed(2),
    subject: `${order.productSnapshot?.name || 'Moodmold'} 预约金`,
    product_code: 'QUICK_WAP_WAY',
    quit_url: `${base}/moodmold.html?pay_cancel=${encodeURIComponent(order.id)}`,
  };

  const params = {
    app_id: process.env.ALIPAY_APP_ID,
    method: 'alipay.trade.wap.pay',
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp: new Date().toISOString().slice(0, 19).replace('T', ' '),
    version: '1.0',
    notify_url: notifyUrl,
    return_url: returnUrl,
    biz_content: JSON.stringify(bizContent),
  };
  params.sign = signParams(params);

  const gateway = process.env.ALIPAY_GATEWAY || 'https://openapi.alipay.com/gateway.do';
  const qs = new URLSearchParams(params).toString();
  return { url: `${gateway}?${qs}` };
}

export function verifyAlipayNotify(params) {
  if (!configured() || !params?.sign) return false;
  const sign = params.sign;
  const publicPem = process.env.ALIPAY_PUBLIC_KEY_PEM || '';
  // M0 §1.5-5：无支付宝公钥 → 一律拒绝（fail-closed）。原默认 dev-mode 放行会让伪造回调被当真。
  if (!publicPem) return false;
  const pem = publicPem.includes('\\n') ? publicPem.replace(/\\n/g, '\n') : publicPem;
  const sorted = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(sorted);
  verifier.end();
  return verifier.verify(pem, sign, 'base64');
}
