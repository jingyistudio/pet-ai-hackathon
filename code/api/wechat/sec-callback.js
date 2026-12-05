// api/wechat/sec-callback.js — 微信「消息推送」回调（接收 mediaCheckAsync 图片内容安全异步结果）。§3 UGC fail-closed。
//
// 这是小程序后台【开发管理 → 开发设置 → 消息推送】配置的服务器地址（整个小程序只有一个推送地址）。
//   · GET  ：URL 校验。微信带 signature/timestamp/nonce/echostr，校验 token 通过后原样回 echostr。
//   · POST ：事件推送。本路由只处理 Event=wxa_media_check（图片异步检测结果），据 trace_id 落库 moderation_status；
//            其它事件一律忽略并回 'success'（避免微信重试）。
//
// 兼容明文/安全(加密)两种模式 + JSON/XML 两种数据格式：
//   · 明文：query 带 signature；body 为 JSON 或 XML，直接解析。
//   · 安全：query 带 msg_signature + encrypt_type=aes；body 里 Encrypt 字段需用 EncodingAESKey 解密(AES-256-CBC)。
//
// 两种接入模式（二选一）：
//   ① 微信云托管「免服务器接收消息推送」(推荐·免域名)：mp 后台消息推送选「云托管」+ env=prod +
//      服务=your-service + 路径=/api/wechat/sec-callback。微信经可信内网直送、无签名 →
//      本服务【不配 WECHAT_MSG_TOKEN】即按可信处理（不验签）。
//   ② URL 模式(自有已备案域名)：mp 后台填 https://<域名>/api/wechat/sec-callback + 令牌Token →
//      配 WECHAT_MSG_TOKEN(与后台一致) 后做 GET echostr 校验 + POST 签名校验（公网防伪造）。
// 环境变量（云托管控制台按模式配）：
//   · WECHAT_MSG_TOKEN     ：仅 URL 模式需要(与后台「令牌Token」一致)；云托管免服务器模式【留空】。
//   · WECHAT_MSG_AES_KEY   ：「消息加密密钥(EncodingAESKey)」43 位（仅 URL 安全模式需要；明文/云托管可空）。
//   · WECHAT_APP_ID        ：小程序 AppID（安全模式解密后校验 appid，可选）。
import crypto from 'node:crypto';
import { ensureReady } from '../../lib/init.js';
import { sql } from '../../lib/db.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { clientIp } from '../../lib/http.js';

function sha1(str) {
  return crypto.createHash('sha1').update(str).digest('hex');
}

// 微信签名 = sha1( 把若干段升序排序后拼接 )。明文用 [token,ts,nonce]；安全模式 [token,ts,nonce,encrypt]。
export function calcSignature(...parts) {
  return sha1(parts.filter((p) => p != null).sort().join(''));
}

// 安全模式解密：AES-256-CBC，key=base64(EncodingAESKey+'=')，iv=key 前 16 字节；
// 明文结构 = random(16) + msgLen(4,大端) + msg + appid，去 PKCS7 padding。
export function decryptMsg(encrypt, encodingAesKey, expectedAppId) {
  const key = Buffer.from(encodingAesKey + '=', 'base64');
  const iv = key.subarray(0, 16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(false);
  let buf = Buffer.concat([decipher.update(Buffer.from(encrypt, 'base64')), decipher.final()]);
  const pad = buf[buf.length - 1];
  if (pad > 0 && pad <= 32) buf = buf.subarray(0, buf.length - pad);
  const content = buf.subarray(16);
  const msgLen = content.readUInt32BE(0);
  const msg = content.subarray(4, 4 + msgLen).toString('utf8');
  const appid = content.subarray(4 + msgLen).toString('utf8');
  if (expectedAppId && appid && appid !== expectedAppId) throw new Error('appid mismatch');
  return msg;
}

// 从 JSON 或 XML 文本里取关键字段（微信 JSON 用 Event/trace_id/result.suggest；XML 用同名标签）。
export function extractFields(text) {
  try {
    const j = JSON.parse(text);
    return {
      event: j.Event || j.event,
      traceId: j.trace_id,
      suggest: j.result && j.result.suggest,
      errcode: j.errcode,
      encrypt: j.Encrypt,
    };
  } catch (e) { /* 非 JSON，按 XML 解析 */ }
  const pick = (tag) => {
    const m = text.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`, 'i'));
    return m ? m[1].trim() : undefined;
  };
  return {
    event: pick('Event'),
    traceId: pick('trace_id'),
    suggest: pick('suggest'),
    errcode: pick('errcode'),
    encrypt: pick('Encrypt'),
  };
}

// 结果 → moderation_status（fail-closed：只有明确 pass 才放行，其余隐藏）。
export function statusFromResult({ suggest, errcode }) {
  if (errcode != null && String(errcode) !== '0') return 'fail'; // 检测失败 → fail-closed
  if (suggest === 'pass') return 'pass';
  if (suggest === 'risky') return 'risky';
  return 'review'; // review / 未知 → 隐藏(待人工)
}

// ── P2-27 形状校验 ───────────────────────────────────────────────────────────────
// 为什么需要：云托管「免服务器接收消息推送」是【不验签】直送模式（WECHAT_MSG_TOKEN 必须留空，
//   配了反而切成验签模式、微信内网直送会被拒收）。所以本路由在生产上收到的 POST 无法凭签名分辨来源，
//   任何能访问容器公网域名的人都能投一条进来。形状校验＝把明显不是微信推送的垃圾在碰数据库之前挡掉，
//   降低伪造成本收益比（真正的门槛仍是 trace_id 不可猜 + 下面的单向收紧状态机）。
const TRACE_RE = /^[A-Za-z0-9_.:@=+-]{6,128}$/;   // 微信 trace_id 是一串不含空白的短标识
const SUGGEST_OK = new Set(['pass', 'risky', 'review']);
export function isPlausibleMediaCheck({ traceId, suggest, errcode }) {
  if (!traceId || !TRACE_RE.test(String(traceId))) return false;
  if (suggest != null && String(suggest) !== '' && !SUGGEST_OK.has(String(suggest))) return false;
  if (errcode != null && String(errcode) !== '' && !/^-?\d{1,10}$/.test(String(errcode))) return false;
  return true;
}

// 单向收紧：已经拿到「不放行」判定(fail/risky/review)的记录，不接受任何把它改回 pass 的推送。
// 为什么安全：正常链路下一条 media_assets 只会收到【一次】微信回调（触发一次检测 = 一个 trace_id
//   = 一个结果推送；微信重试也是同一个结果），所以真实回调永远是从 'pending'/'skip' 起步，不会被挡。
// 逃生口：真被误杀了，后台「人工复核放行」(lib/social.js adminActPost op=approve_images) 仍能改成 pass，
//   不依赖本回调 —— 所以这里收紧不会造成"图永远见不了天日"的死局。
// 被锁住的状态写在下面那条 SQL 的 NOT IN 里（'fail','risky','review'）；改动请连同本段注释一起改。
export const LOCKED_STATUSES = ['fail', 'risky', 'review'];

function readRawBody(req) {
  if (typeof req.body === 'string') return Promise.resolve(req.body);
  if (req.body && typeof req.body === 'object') return Promise.resolve(JSON.stringify(req.body));
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  const token = process.env.WECHAT_MSG_TOKEN || '';
  const q = req.query || {};
  const { signature, msg_signature, timestamp, nonce, echostr } = q;
  // secureMode：配了 WECHAT_MSG_TOKEN = URL 模式(公网域名)，需验签防伪造；
  //             未配 = 微信云托管「免服务器」可信内网直送，无签名，按可信处理。
  const secureMode = !!token;

  // ── GET：URL 模式的 echostr 校验（云托管免服务器模式一般不走 GET）──
  if (req.method === 'GET') {
    if (secureMode && calcSignature(token, timestamp, nonce) !== signature) {
      console.warn('[sec-callback] GET 签名校验失败');
      return res.status(401).send('invalid signature');
    }
    return res.status(200).send(String(echostr ?? ''));
  }

  if (req.method !== 'POST') return res.status(405).send('method not allowed');

  // ── POST：事件推送 ──
  try {
    // 限流（P2-27）：免服务器模式不验签 → 本入口在公网上是"无鉴权的数据库写入口"，必须有量的上限。
    // 阈值给得很宽（远高于真实回调量），只为挡住脚本级刷量；被挡时【回 429 而不是 'success'】，
    //   微信收到非 success 会重试 → 万一误伤真回调，下一次重试还能落库，不会把用户的图永远卡在待定。
    await ensureReady();
    await assertRateLimit({ scope: 'sec_callback_ip', subject: clientIp(req), limit: 600, windowSeconds: 60 });

    const raw = await readRawBody(req);
    let fields = extractFields(raw);

    if (msg_signature || q.encrypt_type === 'aes') {
      // 安全(加密)模式：校验 msg_signature 后解密 Encrypt 再解析。
      const aesKey = process.env.WECHAT_MSG_AES_KEY || '';
      if (!aesKey) {
        console.error('[sec-callback] 收到加密推送但未配 WECHAT_MSG_AES_KEY');
        return res.status(200).send('success'); // 回 success 防重试；待配密钥
      }
      if (secureMode && calcSignature(token, timestamp, nonce, fields.encrypt) !== msg_signature) {
        console.warn('[sec-callback] POST 安全模式 msg_signature 校验失败');
        return res.status(401).send('invalid signature');
      }
      fields = extractFields(decryptMsg(fields.encrypt, aesKey, process.env.WECHAT_APP_ID));
    } else if (secureMode) {
      // 明文 URL 模式：校验 signature 防公网伪造。
      if (calcSignature(token, timestamp, nonce) !== signature) {
        console.warn('[sec-callback] POST 明文签名校验失败');
        return res.status(401).send('invalid signature');
      }
    }
    // else = 云托管免服务器模式(无 token/无签名)：微信可信内网直送，不验签直接处理。
    //   ⚠️ 这条路没有签名可验（配了 WECHAT_MSG_TOKEN 会切成验签模式、内网直送反而被拒收），
    //   所以防伪造靠三层，缺一不可：① trace_id 不可猜（只有微信和本服务知道）；
    //   ② 上面的 IP 限流（挡脚本刷量）；③ 下面的形状校验 + 单向收紧状态机（伪造也改不回 pass）。

    // 只处理图片异步检测结果；其它事件忽略（回 success 防微信重试）。
    if (fields.event === 'wxa_media_check' && fields.traceId) {
      // 形状不合法 = 肯定不是微信推的，直接丢弃，绝不拿它去碰库。
      if (!isPlausibleMediaCheck(fields)) {
        console.warn('[sec-callback] 丢弃形状不合法的 media_check 推送 reason=bad_payload_shape');
        return res.status(200).send('success');
      }
      const status = statusFromResult(fields);
      // 单向收紧（见上 LOCKED_STATUSES 注释）：不接受"把已判不放行的记录改回 pass"。
      //   ⚠️ 反向(pass→fail/risky)仍放行——后台人工放行过的图，事后真收到微信违规判定必须能收紧。
      const { rowCount } = await sql`
        UPDATE media_assets SET moderation_status = ${status}
        WHERE sec_trace_id = ${fields.traceId}
          AND (${status}::text <> 'pass' OR coalesce(moderation_status, '') NOT IN ('fail', 'risky', 'review'))
      `;
      console.log(`[sec-callback] media_check trace=${fields.traceId} suggest=${fields.suggest} errcode=${fields.errcode} → ${status} (更新 ${rowCount} 行)`);
      if (!rowCount && status === 'pass') {
        // 落不下去多半是两种：trace_id 根本不存在(疑似伪造) 或 该记录已判不放行(被单向收紧挡住)。
        // 记清楚，别只写"更新 0 行"——真被误杀时人要能在后台用「人工复核放行」救回来。
        console.warn(`[sec-callback] pass 未落库 trace=${fields.traceId} reason=locked_or_unknown_trace（如确属误杀，走后台人工复核放行）`);
      }
      // 自定义首页背景(home_bg)判为不通过 → 若该图正被某宠物用作 scene 背景，回退成默认(scene=NULL)，
      //   杜绝违规背景在主人主页/访客名片对外显示（背景存在 pets.scene，不像动态照走展示前 gate，需在此主动回退）。
      // 🔒 必须挂在 rowCount>0 上：这条 UPDATE 会清掉别人的宠物背景，只有"本次判定真的落库了"才允许触发；
      //   否则一条被状态机挡下/找不到记录的推送照样能把人家的背景抹掉。
      if (status !== 'pass' && rowCount) {
        const { rowCount: reverted } = await sql`
          UPDATE pets SET scene = NULL, updated_at = now()
          WHERE scene IN (
            SELECT blob_url FROM media_assets
            WHERE sec_trace_id = ${fields.traceId} AND asset_type = 'home_bg'
          )
        `;
        if (reverted) console.log(`[sec-callback] home_bg 未过审 → 回退 ${reverted} 只宠物背景为默认`);
      }
    }

    // 微信要求 5s 内回 'success' 或空串，否则会重试。
    return res.status(200).send('success');
  } catch (e) {
    // 限流命中要如实回 429：微信收到非 success 会重试，真回调下一轮还能落库（回 success 就等于永久丢弃）。
    if (e && e.status === 429) {
      console.warn('[sec-callback] 限流拦截 reason=rate_limited（同一来源 60 秒内超过 600 次推送）');
      return res.status(429).send('rate limited');
    }
    console.error('[sec-callback] 处理异常:', e && e.stack ? e.stack : e);
    return res.status(200).send('success'); // 即便异常也回 success 防重试；图维持 pending=隐藏(fail-closed)。
  }
}
