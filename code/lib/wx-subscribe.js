// lib/wx-subscribe.js — 发送微信【一次性订阅消息】(服务通知)。宠物类目只能用一次性订阅：
//   用户每 requestSubscribeMessage 授权一次 → 服务端可下发一条对应模板消息（不限下发时间）。
//   取 access_token 复用 lib/wx-cloudcall（优先云调用免 AppSecret；定时任务无 req 时走容器令牌文件）。
//
//     1) 公众平台「订阅消息-公共模板库」选用「一次性订阅」的成长/天气提醒模板 → 得到 template_id，
//        填到环境变量 REMINDER_TMPL_GROWTH（本文件只发，不认字段名——data 由调用方按模板字段拼）。
//     2) 云托管「云调用-微信令牌配置」放行路径 /cgi-bin/message/subscribe/send（否则云调用 token 调不通）。
//   两者任一没配 → 发送返回 { ok:false, reason }，上层记录不推、不报错崩溃。
import { wxApiToken } from './wx-cloudcall.js';
import { fetchWithTimeout } from './fetch-timeout.js';

// miniprogram_state：点通知跳进小程序时进哪个版本。'trial'=体验版、'formal'=正式版。
//   在那之前 'trial' 是对的（正式版里还没有落点页 pages/petdata?view=hdue，那是 2026-08-09 才写的，
//   线上正式版当时还停在 1.0.7）——通知落到一个没有这个页面的旧版本上，用户点开就是打不开。
//   发布之后 'trial' 就变成了错的默认：非体验成员（＝绝大多数真实用户）点通知同样打不开。
//   环境变量 REMINDER_MP_STATE 仍然能覆盖，要临时切回体验版随时能切。
const DEFAULT_STATE = (process.env.REMINDER_MP_STATE || 'formal').trim();

/**
 * 发一条一次性订阅消息。
 * @param {object} p
 *   openid      收件人 openid（必填）
 *   templateId  模板 id（必填，来自公众平台）
 *   page        点击通知跳转的小程序页面（如 'pages/pet/pet?petId=xxx'）
 *   data        模板数据，形如 { thing1:{value:'…'}, time2:{value:'…'} }（字段名以模板为准）
 *   state       'developer'|'trial'|'formal'，缺省用 DEFAULT_STATE
 *   req         可选：有请求上下文时透传云调用令牌（定时任务不传，走容器令牌文件）
 * @returns {Promise<{ok:boolean, reason?:string, errcode?:number, errmsg?:string}>}
 */
// 🔴 2026-08-09 修：本文件此前**只有带令牌的 https 那一条路**，令牌拿不到就直接 no_wx_token 返回——
//   跟 lib/wechat-sec.js 几个月前那次「内容安全装了没通」是**同一个坑同一个形态**（见那个文件抬头的血泪）：
//   真正确定可用、且**不需要任何令牌**的是【开放接口服务】——容器内用 http(不是 https) 直连
//   api.weixin.qq.com，平台拦截外呼时自动注入鉴权（COS 取密钥 / 小程序码 / 内容安全都走这条）。
//   顺序照抄 wechat-sec.callWxApi：① 开放接口服务 → ②③ 令牌（wxApiToken 统一给出）。
//   「确定答复」= 微信真的给了结论：0 成功、43101 用户没授权/额度用完、47003 字段不匹配、
//   40003 openid 错、40037 模板 id 错。其余（48001 未授权该接口、41001 缺 token、网络异常）
//   都算"这条路没走通"，换下一条——别把没走通当成发送结论用掉。
const DEFINITIVE = [0, 43101, 47003, 40003, 40037];
export async function sendSubscribeMessage({ openid, templateId, page, data, state, req }) {
  if (!openid || !templateId) return { ok: false, reason: 'missing_openid_or_template' };
  const payload = {
    touser: openid,
    template_id: templateId,
    page: page || 'pages/home/home',
    miniprogram_state: (state || DEFAULT_STATE),
    lang: 'zh_CN',
    data: data || {},
  };
  const body = JSON.stringify(payload);
  const attempts = [{ url: 'http://api.weixin.qq.com/cgi-bin/message/subscribe/send', source: 'open_api_service' }];
  const auth = await wxApiToken(req);
  if (auth) {
    attempts.push({
      url: `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?${auth.param}=${encodeURIComponent(auth.token)}`,
      source: auth.source,
    });
  }
  let last = null;
  for (const a of attempts) {
    try {
      const r = await fetchWithTimeout(a.url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      }, 15000);
      const j = await r.json().catch(() => ({}));
      if (j.errcode === 0) return { ok: true, source: a.source };
      if (DEFINITIVE.indexOf(j.errcode) >= 0) {
        console.warn('[wx-subscribe] send 被拒:', j.errcode, j.errmsg, '经', a.source);
        return { ok: false, reason: 'wx_error', errcode: j.errcode, errmsg: j.errmsg, source: a.source };
      }
      last = j;
      console.warn(`[wx-subscribe] 经 ${a.source} 没拿到确定答复:`, j.errcode, j.errmsg);
    } catch (e) {
      last = { errmsg: String((e && e.message) || e) };
      console.warn(`[wx-subscribe] 经 ${a.source} 调用异常:`, last.errmsg);
    }
  }
  // 每条路都没走通 → 基础设施问题（没开通/没放行/网络），**不标记已推**，下次自动重试。
  return { ok: false, reason: 'no_channel', errcode: last && last.errcode, errmsg: last && last.errmsg };
}

export default { sendSubscribeMessage };
