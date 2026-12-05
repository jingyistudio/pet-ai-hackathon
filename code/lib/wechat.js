/** Exchange mini program wx.login code for openid (WeChat jscode2session). */
export async function code2Session(code) {
  const appId = process.env.WECHAT_APP_ID;
  const secret = process.env.WECHAT_APP_SECRET;
  if (!appId || !secret) {
    const err = new Error('WeChat login not configured (WECHAT_APP_ID / WECHAT_APP_SECRET)');
    err.status = 503;
    throw err;
  }

  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.searchParams.set('appid', appId);
  url.searchParams.set('secret', secret);
  url.searchParams.set('js_code', code);
  url.searchParams.set('grant_type', 'authorization_code');

  const res = await fetch(url.toString(), { signal: AbortSignal.timeout(5000) });
  const data = await res.json();
  if (data.errcode) {
    const err = new Error(data.errmsg || `WeChat auth failed (${data.errcode})`);
    err.status = 401;
    throw err;
  }
  if (!data.openid) {
    const err = new Error('WeChat response missing openid');
    err.status = 502;
    throw err;
  }

  return {
    openid: data.openid,
    sessionKey: data.session_key,
    unionid: data.unionid || null,
  };
}
