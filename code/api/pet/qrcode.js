// GET /api/pet/qrcode?petId=  |  ?token=  |  ?purpose=boarding&token=<交接token>
// 生成可扫的「小程序码」(getUnlimitedQRCode)：
//   · 默认(访客名片)：扫码直达 visitor；scene = 该宠物 petId（优先），petId 超 32/含非法字符 → 退用该宠物短 nfcToken（§④ scene≤32）。
//   · purpose=boarding(寄养交接卡·冷启动§C)：扫码直达 pages/care/care 只读交接页；scene = 限时交接 token（已是短 base62 串，直接用）。
//   env_version = 'release'(正式版，2026-08-14 小程序发布后改的默认值；可由 WECHAT_QR_ENV_VERSION 切回 'trial')。
//   ⚠️ purpose=claim / tag 这两条是「要印到实体卡·金属牌上给外人扫」的码：非 release 一律【不出码】，
//     返回 { ready:false, trialBlocked:true, code:'qr_env_not_release' }（印错了只能整批重印，见下方硬闸注释）。
// 取 token 优先走云托管【云调用】(免 AppSecret；控制台放行 /wxa/getwxacodeunlimit)，回退 AppSecret；
//   都没有 → fail-closed 返回 needsConfig（前端保留占位/提示，绝不给假码）。
import { corsPreflight, json, error, noStore, clientIp } from '../../lib/http.js';
import { ensureReady } from '../../lib/init.js';
import { getNfcToken, getNfcTokensForPets, getPetById } from '../../lib/pets.js';
import { resolveBoardingToken } from '../../lib/boarding.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { wxApiToken } from '../../lib/wx-cloudcall.js';

const VISITOR_PAGE = 'pages/visitor/visitor';
const CARE_PAGE = 'pages/care/care'; // 寄养交接卡只读页（冷启动§C）
const CLAIM_PAGE = 'pages/claim/claim'; // 领取卡落地页（通用码扫进来 → 页面内输领取码）
// 🔴 2026-08-05 修：金属身份牌落地页曾错写成 'pages/tag/tag'——这个页面从未存在过
//   （小程序真正的落地页是 pages/claim/claim，它同时处理"输领取码"与"扫牌绑定"两条线，
//   见该文件顶部注释）。此前所有已出的牌码打开即报「网络有点慢」，其实是落到一个不存在
//   的页面上。批量出码前发现，尚未印刷，未流入线下。
const TAG_PAGE = CLAIM_PAGE;
//   发布之前 'trial' 是对的（正式版码扫开的是一个还没发布的小程序）；发布之后它就是错的默认——
//   而且它卡着的不只是体验：下面那道硬闸要求实体码必须是 release，所以只要这里还是 trial，
//   ⚠️ 硬闸一个字没动：印到卡/牌上的码仍然必须 release 才给出，这条保护还在。
//   环境变量 WECHAT_QR_ENV_VERSION 仍然能覆盖，要回体验版随时能切。
const ENV_VERSION = () => (process.env.WECHAT_QR_ENV_VERSION || 'release').trim();
const SCENE_RE = /^[A-Za-z0-9!#$&'()*+,/:;=?@._~-]+$/; // getUnlimitedQRCode scene 允许字符集
const sceneSafe = (s) => !!s && s.length <= 32 && SCENE_RE.test(s);

// 内存缓存(单容器)：env:scene → dataURL，避免重复调微信(小程序码有频次限制)。码内容稳定故可长缓存。
// LRU：Map 保持插入顺序，命中时"删了再放"把它挪到队尾，超上限只淘汰队首(最久没人用的)那一条。
// 🔴 以前是 `if (CACHE.size > 5000) CACHE.clear()`——一条越界就把所有人的码全丢掉，
//   正常访客跟着一起重新去微信出码，等于把攻击成本转嫁给真实用户，还平白烧出码配额。
// 上限压到 1000：每条是一张 280px 码的 base64（约 10–40KB），5000 条最坏能吃掉上百 MB，
//   单容器内存扛不住；1000 条足够覆盖现阶段活跃宠物/身份牌，命中率不受影响。
// 三个导出仅为「能单测淘汰顺序」；运行时只有本文件用。
export const CACHE_MAX = 1000;
export const CACHE = new Map();
export function cacheGet(key) {
  if (!CACHE.has(key)) return null;
  const v = CACHE.get(key);
  CACHE.delete(key); CACHE.set(key, v); // 触碰即刷新热度
  return v;
}
export function cacheSet(key, value) {
  if (CACHE.has(key)) CACHE.delete(key);
  CACHE.set(key, value);
  while (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (String(req.query?.purpose || '').trim() === 'boarding') noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    const purpose = String(req.query.purpose || '').trim();
    let scene, sceneType, page;
    let visitorPetId = ''; // 默认(访客名片)分支才有；缓存未命中时据它做存在性校验 + 限流

    if (purpose === 'claim') {
      // 领取卡·【通用】小程序码：所有领取卡印同一个码，码里【不含任何信息】，
      //   只负责把人带进领取页；具体领哪只完全靠主人输入卡上的领取码。
      //   → scene 是固定常量，缓存命中率 100%，也不再需要逐张调微信出码。
      scene = 'claim'; sceneType = 'universalClaim'; page = CLAIM_PAGE;
    } else if (purpose === 'tag') {
      // 金属身份牌：每个牌一个 tag_id，scene = tag_id，扫码直达身份牌页。
      const tid = String(req.query.tagId || req.query.tag || '').trim();
      if (!sceneSafe(tid)) return json(res, 400, { error: 'tagId required or invalid', code: 'bad_tag_id' }, req);
      await ensureReady();
      await assertRateLimit({ scope: 'tag_qr', subject: tid, limit: 12, windowSeconds: 60 });
      scene = tid; sceneType = 'tagId'; page = TAG_PAGE;
    } else if (purpose === 'boarding') {
      // 寄养交接卡（冷启动§C）：scene = 限时交接 token（已是短 base62 串），扫码直达只读交接页。
      const bt = String(req.query.token || '').trim();
      if (!sceneSafe(bt)) return json(res, 400, { error: 'boarding token required or invalid', code: 'bad_boarding_token' }, req);
      await ensureReady();
      await assertRateLimit({ scope: 'boarding_qr', subject: bt, limit: 12, windowSeconds: 60 });
      if (!(await resolveBoardingToken(bt))) return json(res, 404, { error: 'boarding token expired', code: 'boarding_expired' }, req);
      scene = bt; sceneType = 'boardingToken'; page = CARE_PAGE;
    } else {
      // 默认：访客名片。scene = petId（优先），超 32/含非法字符 → 退用该宠物短 nfcToken。
      let petId = String(req.query.petId || '').trim();
      let token = String(req.query.token || '').trim();
      if (!petId && token) {
        await ensureReady();
        const row = await getNfcToken(token);
        if (!row) return json(res, 404, { error: 'token not found' }, req);
        // 🔒 本分支【无鉴权】。商家领取卡在被领走之前，绝不能用 token 换出宠物 id：
        //    否则拿到卡（或隔着包装扫到码）的人不用输口令就拿到了内部标识，
        //    还能拿到一张指向访客名片页的码。未认领的领取卡一律当作不存在。T-HANDOFF。
        if (row.token_type === 'claim_card' && !row.claimed_at) {
          return json(res, 404, { error: 'token not found' }, req);
        }
        petId = row.pet_id;
      }
      if (!petId) return json(res, 400, { error: 'petId or token required' }, req);

      visitorPetId = petId;
      scene = petId; sceneType = 'petId'; page = VISITOR_PAGE;
      if (!sceneSafe(scene)) {
        if (!token) {
          await ensureReady();
          const map = await getNfcTokensForPets([petId]);
          token = (map && map[petId]) || '';
        }
        if (sceneSafe(token)) { scene = token; sceneType = 'token'; }
        else return json(res, 400, { error: 'petId 超出 scene 32 字符且无可用短 token', code: 'scene_too_long' }, req);
      }
    }

    const envVersion = ENV_VERSION();

    // 🔒 硬闸：要【印到实体卡/牌上】的码，必须是正式版码。
    //   体验版(trial)码只有小程序体验成员扫得开，顾客扫了就是一句"打不开"；而卡是纸、牌是金属，
    //   印出去不能重写、只能整批重印重发 —— 这个错一旦流到线下就是钱和信任一起赔。
    //   ⚠️ 2026-08-14 更新：本文件默认值已由 'trial' 改成 'release'（小程序 1.0.9 已正式发布），
    //   和同仓 lib/nfc-link.js / lib/wx-subscribe.js 现在三处一致，不再有"两套机制默认值相反"这个坑。
    //   **但这道闸一个字没动**：它不靠"记得设环境变量"，而是无论默认值是什么，只要当次出码环境
    //   不是 release 就直接不出码——万一以后有人为了调试把环境变量切回 trial，实体码依然出不去。
    if ((purpose === 'claim' || purpose === 'tag') && envVersion !== 'release') {
      console.warn(`[pet/qrcode] 拒绝出实体码 purpose=${purpose} envVersion=${envVersion} reason=env_not_release`);
      return json(res, 200, {
        ready: false, trialBlocked: true, code: 'qr_env_not_release',
        scene, sceneType, page, envVersion,
        note: '当前出码环境不是正式版，这样的码印到卡/牌上顾客扫不开。请先把 WECHAT_QR_ENV_VERSION 设为 release（并确认小程序已正式发布）再出码。',
      }, req);
    }

    const cacheKey = `${envVersion}:${page}:${scene}`;
    const cached = cacheGet(cacheKey);
    if (cached) {
      return json(res, 200, { ready: true, qrImage: cached, scene, sceneType, page, envVersion, cached: true }, req);
    }

    // ── 缓存未命中 → 真要去调微信了，先把访客名片这条【无鉴权】路径的闸门补上（P2-29）──
    // 为什么放在缓存判断【之后】：小程序码有微信侧的日配额，配额被刷爆＝全站所有人的名片码都出不来；
    //   而缓存命中不消耗配额，所以真实访客反复扫同一只永远走缓存、永远不会被限流碰到。
    // 阈值刻意给得宽：这条是"访客扫码看名片"的主路径，宁可放过也不能挡住真人。
    if (visitorPetId) {
      await ensureReady();
      // 存在性校验：宠物不存在就别去微信换码——否则任何人拿一串随机 id 就能替我们烧配额。
      const pet = await getPetById(visitorPetId);
      if (!pet) return json(res, 404, { error: 'pet not found', code: 'pet_not_found' }, req);
      await assertRateLimit({ scope: 'pet_qr_pet', subject: visitorPetId, limit: 30, windowSeconds: 60 });
      await assertRateLimit({ scope: 'pet_qr_ip', subject: clientIp(req), limit: 120, windowSeconds: 60 });
    }

    // 依次尝试三条取码路（任一拿到 PNG 即成）——覆盖云托管全部令牌机制：
    //   ① 开放接口服务：HTTP 直连 api.weixin.qq.com 免 token（平台拦截【外呼】注入鉴权，控制台开关已开即生效）；
    //   ② 请求头 X-WX-CLOUDBASE-ACCESS-TOKEN（小程序 callContainer 经微信链路注入）→ ?cloudbase_access_token=；
    //   ③ wxApiToken：定时推送令牌文件 /.tencentcloudbase/wx/... 或 AppSecret 回退 → ?param=token。
    // 成功仅认 PNG 魔数(0x89)；JSON/HTML 一律当失败、换下一条；全失败才 fail-closed（保留占位，绝不给假码）。
    const body = JSON.stringify({ scene, page, env_version: envVersion, check_path: false, width: 280 });
    const genQr = async (url) => {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(8000) });
        const buf = Buffer.from(await r.arrayBuffer());
        // 小程序码可能是 PNG(0x89) 或 JPEG(0xFF D8)——开放接口服务代理实测回的是 JPEG。两者都收，按魔数定 MIME。
        if (buf[0] === 0x89 && buf[1] === 0x50) return { buf, mime: 'image/png' };
        if (buf[0] === 0xFF && buf[1] === 0xD8) return { buf, mime: 'image/jpeg' };
        let j = {}; if (buf[0] === 0x7B) { try { j = JSON.parse(buf.toString('utf8')); } catch (e) { /* keep */ } }
        return { err: (j.errcode != null || j.errmsg) ? j : { errmsg: buf.toString('utf8').slice(0, 120) } };
      } catch (e) { return { err: { errmsg: String((e && e.message) || e) } }; }
    };

    const base = 'api.weixin.qq.com/wxa/getwxacodeunlimit';
    const attempts = ['http://' + base]; // ① 开放接口服务（必须 http、不带 token）
    const hdrTok = req.headers && (req.headers['x-wx-cloudbase-access-token'] || req.headers['x-wx-cloudbase-accesstoken']);
    if (hdrTok) attempts.push(`https://${base}?cloudbase_access_token=${encodeURIComponent(hdrTok)}`); // ②
    const auth = await wxApiToken();
    if (auth) attempts.push(`https://${base}?${auth.param}=${encodeURIComponent(auth.token)}`); // ③

    let lastErr = null;
    for (const url of attempts) {
      const out = await genQr(url);
      if (out.buf) {
        const dataUrl = `data:${out.mime || 'image/png'};base64,${out.buf.toString('base64')}`;
        cacheSet(cacheKey, dataUrl); // LRU，超上限只淘汰最旧一条（见上）
        return json(res, 200, { ready: true, qrImage: dataUrl, scene, sceneType, page, envVersion }, req);
      }
      lastErr = out.err || lastErr;
    }
    // 全部失败：fail-closed（前端保留占位）；把 errcode/errmsg 透出来便于排查。
    console.warn('[pet/qrcode] 所有取码路均失败:', lastErr && lastErr.errcode, lastErr && lastErr.errmsg);
    return json(res, 200, {
      ready: false, needsConfig: true, scene, sceneType, page, envVersion,
      errcode: lastErr && lastErr.errcode, errmsg: lastErr && lastErr.errmsg,
      note: '小程序码生成失败。请确认云托管「开放接口服务」已开启 + 放行 wxacode.getUnlimited（或配 WECHAT_APP_ID/SECRET）。',
    }, req);
  } catch (e) {
    return error(res, e);
  }
}
