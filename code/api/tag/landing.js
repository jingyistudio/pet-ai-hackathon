import { ensureReady } from '../../lib/init.js';
import { getTag, BOUND } from '../../lib/pet-tag.js';
import { getPetById } from '../../lib/pets.js';
import { sql } from '../../lib/db.js';
import { wxApiToken } from '../../lib/wx-cloudcall.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';

//
// 牌上印的是普通方形二维码，内容就是 `https://m.example.com/t/<tagId>` 这条短链：
//   · 微信「扫一扫」→ 命中小程序后台「扫普通链接二维码打开小程序」规则，微信直接打开
//     pages/claim/claim（本服务收不到请求），页面从 options.q 里解析出 tagId。
//   · 手机相机 / 浏览器 → 真的会请求到这里 → 现场生成【短效】URL Link 302 跳进小程序。
//     2026-11-11 起：牌已绑着一只还在的宠物 → 链接直接开访客页（少跳领取页那一下，模拟器实测省约 1.9 秒）；其余照旧开领取页。
//     用短效（1 天）而非永久：永久 URL Link 有总量上限，NFC 是一次性写死进芯片才配用永久；
//     这里每次扫都现生成，短效无总量限制，也顺便挡住配额被恶意刷光。
//   · 同一路径还托管微信规则的【域名校验文件】：WX_QR_VERIFY_FILE（文件名）+
//     WX_QR_VERIFY_CONTENT（文件内容）两条环境变量，内容来自小程序后台下载的 .txt，
//     配好环境变量即生效，不用改代码重新构建。
//
// ⚠️ 本端点只认 pet_tags（金属牌）。NFC 名片卡走 /n/（api/nfc/resolve.js），领取卡走通用

const CLAIM_PAGE = 'pages/claim/claim';
//   不再先开领取页、等它调 GET /api/tag、再 redirectTo 访客页。query 跟领取页 _goBound 拼的一字不差（petId / from=nfc / tag），
//   访客页靠 tag 去后端核牌（拨号门控 + 补记「有人扫了 TA」，见 api/pet/public.js）。
//   没绑 / 废牌 / 挂失 / 宠物没了 / 跳访客页的链接生成失败 → 照旧走领取页，一字不差。
const VISITOR_PAGE = 'pages/visitor/visitor';
const envVersion = () => (process.env.WECHAT_URL_LINK_ENV_VERSION || 'release').trim();

// 单容器内存缓存：「牌|宠物」→ { link, exp }。吸收「同一块牌连着扫几次」，省 generate_urllink 配额。
//   键里带宠物：牌绑上 / 解绑 / 换绑以后，10 分钟内不会还拿着旧链接跳错页。
const LINK_CACHE = new Map();
const LINK_CACHE_MS = 10 * 60 * 1000;
const cacheKey = (tagId, petId) => `${tagId}|${petId || ''}`;

// 只记「这次走了哪条路」，不带任何个人信息（没有看的人、没有宠物）：以后数碰芯片有多少次走了快路线。
function noteRoute(tagId, route) {
  sql`INSERT INTO events (event_name, source, payload)
      VALUES ('tag_landing_route', 'pet_tag', ${JSON.stringify({ tagId: String(tagId || '').slice(0, 64), route })}::jsonb)`.catch(() => {});
}

// 这块牌现在该跳哪：和 resolveTag（GET /api/tag）同一个「已绑定」判断——状态是 bound 且 pet_id 不为空；
//   再确认那只宠物还在、不是还没领走的。直接用上面 getTag 已经查出来的那一行，不再多查一次牌（每多一次查库都吃掉省下来的时间）。
//   废牌（bound 但 pet_id 空）/ 没绑 / 挂失 → null＝照旧去领取页（废牌的自愈照旧由领取页的 GET /api/tag 做）。
async function boundPetId(row) {
  if (!row || row.status !== BOUND || !row.pet_id) return null;
  const pet = await getPetById(row.pet_id);
  if (!pet || pet.status === 'provisioned') return null;
  return String(pet.id);
}

// note（可选）＝主句下面那一小段：隔开一点、字小一号、颜色浅一点。不传＝页面跟原来一字不差（只有微信里打开那一支传）。
function htmlPage(res, status, text, note) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const extra = note ? `<p style="font-size:15px;line-height:1.7;margin:20px 0 0;color:#8a8494">${note}</p>` : '';
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Moodmold</title><body style="margin:0;font-family:-apple-system,system-ui,sans-serif;background:#F1E9E6;color:#5b5566;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px"><div><p style="font-size:17px;line-height:1.7;margin:0">${text}</p>${extra}</div></body>`);
}

async function mintLink(tagId, petId, req) {
  const key = cacheKey(tagId, petId);
  const hit = LINK_CACHE.get(key);
  if (hit && hit.exp > Date.now()) return hit.link;
  const body = JSON.stringify({
    path: petId ? VISITOR_PAGE : CLAIM_PAGE,
    query: petId
      ? `petId=${encodeURIComponent(petId)}&from=nfc&tag=${encodeURIComponent(tagId)}`
      : `token=${encodeURIComponent(tagId)}&from=tagqr`,
    env_version: envVersion(),
    is_expire: true,
    expire_type: 1,
    expire_interval: 1,
  });
  // 与 lib/nfc-link.js 同一套兼容顺序：先走容器内开放接口服务（免 token），失败再带 token 走公网。
  const base = 'api.weixin.qq.com/wxa/generate_urllink';
  const attempts = [{ url: `http://${base}` }];
  const auth = await wxApiToken(req);
  if (auth) attempts.push({ url: `https://${base}?${auth.param}=${encodeURIComponent(auth.token)}` });
  let lastError = null;
  for (const attempt of attempts) {
    try {
      const r = await fetch(attempt.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(5000) });
      const j = await r.json().catch(() => ({}));
      if (j.url_link) {
        LINK_CACHE.set(key, { link: j.url_link, exp: Date.now() + LINK_CACHE_MS });
        return j.url_link;
      }
      lastError = j;
    } catch (e) {
      lastError = { errmsg: String((e && e.message) || e) };
    }
  }
  console.warn('[tag-landing] generate_urllink failed:', petId ? 'visitor' : 'claim', lastError && lastError.errcode, lastError && lastError.errmsg);
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, private, max-age=0');
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
  const id = String(req.query.tagId || '').trim();

  // ① 微信「扫普通链接二维码」域名校验文件：保存规则时微信会来抓 /t/<文件名>
  const vf = (process.env.WX_QR_VERIFY_FILE || '').trim();
  if (vf && id === vf) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end(String(process.env.WX_QR_VERIFY_CONTENT || '').trim());
  }

  try {
    await ensureReady();
    // 每牌限频：防止拿短链刷 generate_urllink 配额（正常一块牌不会一分钟被扫 30 次）
    await assertRateLimit({ scope: 'tag_landing', subject: id.slice(0, 40) || 'none', limit: 30, windowSeconds: 60 });

    // 牌不存在（含乱猜的 id）：中性文案与绑定页同一句，不泄露状态；tag_id 是 nanoid(24) 猜不出来
    const row = await getTag(id);
    if (!row) return htmlPage(res, 404, '这张牌没找到，换一张再试');

    // 微信内置浏览器打不开 URL Link（微信禁止自家 webview 用 URL Link 唤起小程序）→ 只能给文案。
    // 走到这里说明「扫普通链接二维码」规则没命中：要么规则还没发布，要么用户是把链接粘进聊天点开的。
    //    对他说"请用扫一扫"等于什么都没说。指向【确定可用】的那条路：手机相机（实测能直达绑定页）。
    //    换到浏览器就会走下面的 302 跳小程序。菜单字苹果上可能是「在默认浏览器中打开」，所以写两边都对得上的「在浏览器打开」，不写 Safari。
    //    记一条 wechat_hint：只有牌号 + 路线，数这一页被打开多少次，再决定要不要做「微信里一点就开小程序」（二维码 / 开放标签 / 复制链接这次都不做）。
    if (/MicroMessenger/i.test(String(req.headers['user-agent'] || ''))) {
      noteRoute(id, 'wechat_hint');
      return htmlPage(res, 200, '用手机自带的<strong>相机</strong>对准这块牌上的码<br>就能打开 TA 的名片', '牌不在手边？点右上角 <strong>···</strong>，选「在浏览器打开」');
    }

    // 已绑着一只还在的宠物 → 先试直接跳访客页；判断出错 / 链接生成失败都退回领取页（领取页自己会再判一次），绝不给报错页。
    let petId = null;
    try { petId = await boundPetId(row); } catch (e) { petId = null; }
    let link = petId ? await mintLink(id, petId, req) : null;
    let route = link ? 'visitor' : 'claim';
    if (!link) link = await mintLink(id, null, req);
    if (link) { noteRoute(id, petId && route === 'claim' ? 'claim_fallback' : route); res.writeHead(302, { Location: link }); return res.end(); }
    return htmlPage(res, 200, '请在<strong>微信</strong>里扫这块牌上的二维码');
  } catch (e) {
    if (e && (e.status === 429 || e.statusCode === 429)) return htmlPage(res, 429, '扫得太频繁了，歇一下再试');
    console.error('[tag-landing]', e);
    return htmlPage(res, 500, '网络有点慢，稍后再试一下');
  }
}
