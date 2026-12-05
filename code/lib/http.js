// M0 §1.5-6：CORS 按市场白名单，去掉 `*`。每个市场部署各自设 CORS_ALLOWED_ORIGINS（逗号分隔）。
// 小程序经 wx.request/callContainer 不受浏览器 CORS 限制；本白名单主要约束 H5(浏览器)调用方。
const DEFAULT_ALLOWED_ORIGINS = ['https://your-app.example.com'];
function allowedOrigins() {
  const env = process.env.CORS_ALLOWED_ORIGINS;
  const list = env ? env.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS;
  return list.length ? list : DEFAULT_ALLOWED_ORIGINS;
}

export function corsPreflight(res, req) {
  const list = allowedOrigins();
  const origin = req && (req.headers.origin || req.headers.Origin);
  // 命中白名单则回显该 origin，否则回落到首个允许域名（绝不 `*`）
  const allow = origin && list.includes(origin) ? origin : list[0];
  res.setHeader('Access-Control-Allow-Origin', allow);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

export function json(res, status, data, req) {
  corsPreflight(res, req);
  res.status(status).json(data);
}

export function error(res, err, req) {
  const status = err.status || 500;
  const body = { error: err.message || 'Internal Server Error' };
  // 只有明确标了 exposeCode 的错误才把 code / consent 带给前端（如 428 consent_required：前端据此弹同意窗）。
  //   不能无条件带 err.code——数据库 / 系统错误也有 code（23505、ECONNRESET…），那是内部信息。
  if (err.exposeCode) { body.code = err.code; if (err.consent) body.consent = err.consent; }
  json(res, status, body, req);
}

// Bearer-link responses (boarding / transfer) must never be stored by an intermediary
// or replayed from a browser cache after their owner revokes the link.
export function noStore(res) {
  res.setHeader('Cache-Control', 'no-store, private, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return xf.split(',')[0].trim();
  return req.headers['x-real-ip'] || '127.0.0.1';
}
