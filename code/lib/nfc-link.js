import { wxApiToken } from './wx-cloudcall.js';

const PAGE = 'pages/visitor/visitor';

export function nfcLinkConfig() {
  return {
    page: PAGE,
    envVersion: (process.env.WECHAT_URL_LINK_ENV_VERSION || 'release').trim(),
  };
}

export async function generateNfcUrlLink(token, req) {
  const cfg = nfcLinkConfig();
  const query = `nfcToken=${encodeURIComponent(token)}&from=nfc`;
  const body = JSON.stringify({
    path: cfg.page,
    query,
    env_version: cfg.envVersion,
    // 实体卡没有有效期；卡片失效通过后台撤销 token 处理。
    is_expire: false,
  });

  // 与小程序码生成保持同一套兼容顺序：开放接口服务不需要应用密钥；
  // 若某个环境未注入该能力，再使用本次云调用请求头或容器令牌回退。
  const base = 'api.weixin.qq.com/wxa/generate_urllink';
  const attempts = [{ url: `http://${base}`, source: 'open_api_service' }];
  const auth = await wxApiToken(req);
  if (auth) attempts.push({ url: `https://${base}?${auth.param}=${encodeURIComponent(auth.token)}`, source: auth.source });

  let lastError = null;
  for (const attempt of attempts) {
    try {
      const r = await fetch(attempt.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(5000) });
      const j = await r.json().catch(() => ({}));
      if (j.url_link) return { ready: true, urlLink: j.url_link, path: cfg.page, query, envVersion: cfg.envVersion, tokenSource: attempt.source };
      lastError = j;
    } catch (e) {
      lastError = { errmsg: String((e && e.message) || e) };
    }
  }
  console.warn('[nfc] generate_urllink failed:', lastError && lastError.errcode, lastError && lastError.errmsg);
  return {
    ready: false,
    needsConfig: true,
    note: '微信 NFC 链接暂未生成。请确认云托管“开放接口服务”已开启且 /wxa/generate_urllink 已放行，然后退出本页重新进入。',
    errcode: lastError && lastError.errcode,
  };
}
