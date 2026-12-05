/**
 *
 * 跑法：node scripts/test-tag-landing-wechat-hint-1116.mjs   （需要 @electric-sql/pglite；没装会自动跳过）
 * 用 pglite 跑真实 ensureSchema + 真实 api/tag/landing.js；微信接口一律假的、只记账。
 *
 *   W  带微信标识 → 200，第一句原样、第二句在（字小一号、颜色浅一点），不生成链接，记一条只有 tagId + 路线的 wechat_hint。
 *   K  不带微信标识的几种（已绑 / 没绑 / 废牌 / 挂失 / 找不到 / 链接生成失败 / 限频 / 域名校验文件）→ 跟改前逐字节一样
 *      （下面 OLD_PAGE 是改前 v137 版 htmlPage 的原样输出，抄自改前实跑结果）。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();
const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
const re = /await\s+exec\(\s*(`([\s\S]*?)`|'([^']*?)'|"([^"]*?)")\s*\)/g;
let m; const stmts = [];
while ((m = re.exec(body))) stmts.push((m[2] ?? m[3] ?? m[4]).trim());
for (const s of stmts) await db.exec(s);
const shim = `
const __db = globalThis.__PGLITE__;
function tag(strings, ...values) {
  let text = ''; strings.forEach((s, i) => { text += s; if (i < values.length) text += '$' + (i + 1); });
  return __db.query(text, values).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
}
tag.query = (text, params) => __db.query(text, params || []).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
export const sql = tag;
export async function ensureSchema() {}
export async function exec(t) { return __db.exec(t); }
export default { sql, ensureSchema, exec };
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: { [pathToFileURL(ROOT + '/lib/init.js').href]: 'export async function ensureReady() {}\nexport default { ensureReady };\n' },
} });
process.env.SOURCE_GATE = 'off';
delete process.env.WECHAT_URL_LINK_ENV_VERSION;
delete process.env.WX_QR_VERIFY_FILE;
delete process.env.WX_QR_VERIFY_CONTENT;

// 假微信：generate_urllink 记下请求体、回一条假链接（failAll=true 时全部回错）
const mints = [];
let failAll = false;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('wxa/generate_urllink')) {
    mints.push(opts.body);
    if (failAll) return new Response(JSON.stringify({ errcode: 40001, errmsg: 'fail' }), { status: 200 });
    return new Response(JSON.stringify({ errcode: 0, url_link: 'https://wxaurl.cn/fake' + mints.length }), { status: 200 });
  }
  if (u.includes('api.weixin.qq.com')) return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 });
  throw new Error('测试里不许出网：' + u.slice(0, 60));
};

function call(handler, { method = 'GET', query = {}, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      writeHead(c, h) { this.statusCode = c; Object.assign(this._h, h || {}); return this; },
      end(t) { resolve({ status: this.statusCode, body: t == null ? null : String(t), headers: this._h }); return this; },
    };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/' };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 改前（v137）htmlPage 的原样输出——单句页面必须跟它逐字节一样
const OLD_PAGE = (text) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Moodmold</title><body style="margin:0;font-family:-apple-system,system-ui,sans-serif;background:#F1E9E6;color:#5b5566;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px"><div><p style="font-size:17px;line-height:1.7;margin:0">${text}</p></div></body>`;
const OLD_HEADERS = { 'Cache-Control': 'no-store, private, max-age=0', 'Content-Type': 'text/html; charset=utf-8' };
const OLD_CLAIM_BODY = (tag) => JSON.stringify({ path: 'pages/claim/claim', query: `token=${encodeURIComponent(tag)}&from=tagqr`, env_version: 'release', is_expire: true, expire_type: 1, expire_interval: 1 });
const OLD_VISITOR_BODY = (tag, pet) => JSON.stringify({ path: 'pages/visitor/visitor', query: `petId=${encodeURIComponent(pet)}&from=nfc&tag=${encodeURIComponent(tag)}`, env_version: 'release', is_expire: true, expire_type: 1, expire_interval: 1 });
const FIRST = '用手机自带的<strong>相机</strong>对准这块牌上的码<br>就能打开 TA 的名片';
const SECOND = '牌不在手边？点右上角 <strong>···</strong>，选「在浏览器打开」';
const sameHeaders = (h, want) => JSON.stringify(h) === JSON.stringify(want);

const O = 'b0000000-0000-4000-8000-000000000001';
await db.query('INSERT INTO users (id) VALUES ($1)', [O]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('dogA', $1, '豆豆', 'dog', 'ready', '{}')`, [O]);
const tagRow = (id, status, petId, ownerId) => db.query(
  `INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ($1, $2, $3, $4, CASE WHEN $2 = 'bound' THEN now() ELSE NULL END)`,
  [id, status, petId, ownerId]);
await tagRow('W-BOUND', 'bound', 'dogA', O);
await tagRow('W-UNBOUND', 'unbound', null, null);
await tagRow('W-ORPHAN', 'bound', null, O);
await tagRow('W-LOST', 'lost', null, O);
await tagRow('W-FAIL', 'unbound', null, null);
await tagRow('W-FAILB', 'bound', 'dogA', O);
await tagRow('W-RATE', 'unbound', null, null);

const landing = (await import(pathToFileURL(ROOT + '/api/tag/landing.js').href)).default;
const IPHONE = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1' };
const WECHAT_IOS = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50(0x1800323a) NetType/WIFI Language/zh_CN' };
const WECHAT_ANDROID = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; V2309A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0 Mobile Safari/537.36 XWEB/1160065 MMWEBSDK/20240301 MMWEBID/1234 MicroMessenger/8.0.48.2580(0x28003036) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64' };
const routes = async (tag) => (await db.query(`SELECT payload, user_id, pet_id FROM events WHERE event_name = 'tag_landing_route' AND payload->>'tagId' = $1 ORDER BY created_at, id`, [tag])).rows;

// ═══════════════ W 微信里打开 ═══════════════
section('W 微信里打开（加第二句 + 记 wechat_hint）');
{
  const k = mints.length;
  const r = await call(landing, { query: { tagId: 'W-BOUND' }, headers: WECHAT_IOS });
  const b = r.body || '';
  check('W1 带微信标识 → 200、html', r.status === 200 && r.headers['Content-Type'] === 'text/html; charset=utf-8', String(r.status));
  check('W2 第一句原样保留（字号 17、颜色跟原来一样）', b.includes(`<p style="font-size:17px;line-height:1.7;margin:0">${FIRST}</p>`));
  check('W3 第二句在、一字不差', b.includes(SECOND));
  const second = (b.match(/<p style="([^"]*)">牌不在手边/) || [])[1] || '';
  check('W4 第二句：隔开一点、字小一号、颜色浅一点（margin-top > 0、15px < 17px、颜色不是主句的 #5b5566）',
    /margin:\s*\d+px 0 0/.test(second) && !/margin:\s*0px 0 0/.test(second) && /font-size:15px/.test(second) && /color:#[0-9a-fA-F]{6}/.test(second) && !/#5b5566/i.test(second), second);
  check('W5 第二句在第一句下面（同一个块里、排在后面）', b.indexOf(FIRST) > -1 && b.indexOf(SECOND) > b.indexOf(FIRST));
  check('W6 不写 Safari、不写「默认浏览器」', !/Safari|默认浏览器/.test(b));
  check('W7 除第二段外，页面其余部分跟原来一字不差',
    b === OLD_PAGE(FIRST).replace('</p></div></body>', `</p>${(b.match(/<p style="[^"]*">牌不在手边[\s\S]*?<\/p>/) || [''])[0]}</div></body>`));
  check('W8 不生成链接（微信里用不了 URL Link）', mints.length === k);

  const ra = await call(landing, { query: { tagId: 'W-UNBOUND' }, headers: WECHAT_ANDROID });
  check('W9 安卓微信、没绑的牌 → 同样 200 + 两句', ra.status === 200 && (ra.body || '').includes(FIRST) && (ra.body || '').includes(SECOND) && mints.length === k);

  await sleep(200);
  const ev = await routes('W-BOUND');
  check('W10 记了一条 tag_landing_route，route = wechat_hint', ev.length === 1 && ev[0].payload.route === 'wechat_hint', JSON.stringify(ev.map((e) => e.payload)));
  check('W11 这条事件只有 tagId + 路线，不带人、不带宠物',
    ev[0] && Object.keys(ev[0].payload).sort().join(',') === 'route,tagId' && ev[0].payload.tagId === 'W-BOUND' && ev[0].user_id == null && ev[0].pet_id == null);
  const evA = await routes('W-UNBOUND');
  check('W12 每打开一次记一条（安卓那次也记了）', evA.length === 1 && evA[0].payload.route === 'wechat_hint');

  const rn = await call(landing, { query: { tagId: 'W-NOPE' }, headers: WECHAT_IOS });
  await sleep(150);
  check('W13 微信里打开一块找不到的牌 → 照旧 404 原页面（找不到的判断在前面），不记 wechat_hint',
    rn.status === 404 && rn.body === OLD_PAGE('这张牌没找到，换一张再试') && (await routes('W-NOPE')).length === 0);
}

// ═══════════════ K 不带微信标识 → 跟改前一字不差 ═══════════════
section('K 不带微信标识的几种 → 跟改前逐字节一样');
{
  const one = async (tagId, headers = IPHONE) => { const k = mints.length; const r = await call(landing, { query: { tagId }, headers }); return { r, sent: mints.slice(k) }; };

  let x = await one('W-BOUND');
  check('K1 已绑 → 302 访客页，生成请求一字不差、头一样',
    x.r.status === 302 && /^https:\/\/wxaurl\.cn\/fake\d+$/.test(x.r.headers.Location || '') && x.sent.length === 1 && x.sent[0] === OLD_VISITOR_BODY('W-BOUND', 'dogA')
    && sameHeaders(x.r.headers, { 'Cache-Control': OLD_HEADERS['Cache-Control'], Location: x.r.headers.Location }) && x.r.body === null);

  x = await one('W-UNBOUND');
  check('K2 没绑 → 302 领取页，一字不差', x.r.status === 302 && x.sent.length === 1 && x.sent[0] === OLD_CLAIM_BODY('W-UNBOUND') && x.r.body === null);

  x = await one('W-ORPHAN');
  check('K3 废牌 → 302 领取页，一字不差', x.r.status === 302 && x.sent.length === 1 && x.sent[0] === OLD_CLAIM_BODY('W-ORPHAN'));

  x = await one('W-LOST');
  check('K4 挂失 → 302 领取页，一字不差', x.r.status === 302 && x.sent.length === 1 && x.sent[0] === OLD_CLAIM_BODY('W-LOST'));

  x = await one('W-NOPE-2');
  check('K5 找不到 → 404，页面逐字节一样', x.r.status === 404 && x.r.body === OLD_PAGE('这张牌没找到，换一张再试') && sameHeaders(x.r.headers, OLD_HEADERS) && x.sent.length === 0);

  failAll = true;
  x = await one('W-FAIL');
  check('K6 链接生成失败（没绑）→ 200「请在微信里扫」，页面逐字节一样',
    x.r.status === 200 && x.r.body === OLD_PAGE('请在<strong>微信</strong>里扫这块牌上的二维码') && sameHeaders(x.r.headers, OLD_HEADERS));
  x = await one('W-FAILB');
  check('K7 链接生成失败（已绑：访客页、领取页两条都失败）→ 同上逐字节一样',
    x.r.status === 200 && x.r.body === OLD_PAGE('请在<strong>微信</strong>里扫这块牌上的二维码') && x.sent.length === 2 && x.sent[1] === OLD_CLAIM_BODY('W-FAILB'));
  failAll = false;

  x = await one('W-UNBOUND', {});
  check('K8 完全不带 UA → 照旧 302', x.r.status === 302 && x.r.body === null);

  for (let i = 0; i < 30; i++) await call(landing, { query: { tagId: 'W-RATE' }, headers: IPHONE });
  x = await one('W-RATE');
  check('K9 限频（同一块牌一分钟第 31 次）→ 429，页面逐字节一样', x.r.status === 429 && x.r.body === OLD_PAGE('扫得太频繁了，歇一下再试') && sameHeaders(x.r.headers, OLD_HEADERS));
  for (let i = 0; i < 2; i++) await call(landing, { query: { tagId: 'W-RATE' }, headers: WECHAT_IOS });
  const rw = await call(landing, { query: { tagId: 'W-RATE' }, headers: WECHAT_IOS });
  check('K10 微信里打开也照样吃限频（限频在微信判断前面）→ 429', rw.status === 429 && rw.body === OLD_PAGE('扫得太频繁了，歇一下再试'));

  process.env.WX_QR_VERIFY_FILE = 'abc123.txt';
  process.env.WX_QR_VERIFY_CONTENT = 'verify-content-xyz';
  const rv = await call(landing, { query: { tagId: 'abc123.txt' }, headers: WECHAT_IOS });
  check('K11 域名校验文件（带微信 UA 来抓也一样）→ 原样纯文本', rv.status === 200 && rv.body === 'verify-content-xyz' && rv.headers['Content-Type'] === 'text/plain; charset=utf-8');
  delete process.env.WX_QR_VERIFY_FILE; delete process.env.WX_QR_VERIFY_CONTENT;

  await sleep(200);
  const hints = Number((await db.query(`SELECT count(*)::int AS n FROM events WHERE event_name = 'tag_landing_route' AND payload->>'route' = 'wechat_hint'`)).rows[0].n);
  check('K12 wechat_hint 只在微信那几次记（W 段 2 次），别的路线一条都没多记成 wechat_hint', hints === 2, String(hints));
  const r2 = (await routes('W-BOUND')).map((e) => e.payload.route);
  check('K13 同一块牌非微信那次照旧记 visitor（老路线记账不变）', r2.join(',') === 'wechat_hint,visitor', r2.join(','));
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
