/**
 * 兑码分高低、只升不降 —— 端到端（2026-09-19 · create-12）
 *
 * 跑法：node scripts/test-beta-redeem-tier.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 用 pglite 跑真实 ensureSchema + 真实 api/beta/redeem.js + lib/quota.js。不出网。
 * 钉死的那一幕：审核码（20 张）用完的人照超限提示输了个人人都知道的普通码 → 原来页面说「通过」、
 *   回去还是「次数用完」，上限还被永久降成 6 张。现在：码是对的（valid:true）但不换（kept:true），如实告诉他。
 *
 *   A  更低档的码 → 不覆盖、kept + 「你现在的码额度更高」
 *   B  同档别的码 → 不覆盖、kept + 「和你现在的一样」
 *   C  更高档 → 照常覆盖（free→default、default→review、大使→合伙人）
 *   D  调试码：在名单上的人兑别的码 → 不降；不在名单的按 default 算，兑 review 照常升
 *   E  已作废的老调试码按 default 算
 *   F  free 档上线前的老伙伴（库里没记码、按 default 放行）兑普通码 → kept，但顺手把码记上
 *   G  没登录 / 码无效 → 老行为不变
 *   H  compareTiers 的顺序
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
delete process.env.ADMIN_OPENIDS;
process.env.FREE_TIER_FROM = '2026-08-01';            // 这之前注册、没记码的老伙伴按 default（lib/quota.js 模块加载时读）
process.env.DEV_BETA_CODES = 'DEVZZ9TEST0919';
const redeemApi = (await import(pathToFileURL(ROOT + '/api/beta/redeem.js').href)).default;
const { compareTiers } = await import(pathToFileURL(ROOT + '/lib/quota.js').href);

function call(handler, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { resolve({ status: this.statusCode, body: d == null ? null : d }); return this; },
    };
    const req = { method, query: {}, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res))
      .catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails += 1;
};

const P = {};
let n = 0;
async function person(k, code, createdAt) {
  n += 1;
  const id = `a000000${n}-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
  const openid = `oTestRedeemTierAbCdEf${String(n).padStart(2, '0')}`;
  await db.query(`INSERT INTO users (id, beta_code, created_at) VALUES ($1, $2, COALESCE($3::timestamptz, now()))`, [id, code, createdAt || null]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
  P[k] = { id, openid };
}
await person('review', 'DEMOREVIEW');
await person('dflt', 'DEMO2026');
await person('free', null);
await person('amb', 'DEMOAMB');
await person('vip', 'DEMOVIP');
await person('devIn', 'DEVZZ9TEST0919');
await person('devOut', 'DEVZZ9TEST0919');
await person('legacy', 'DEMODEV');
await person('old', null, '2026-07-01T00:00:00Z');
process.env.DEV_QUOTA_OPENIDS = P.devIn.openid;        // 名单只有 devIn（运行时每次读）

const redeem = (k, code) => call(redeemApi, { headers: k ? { 'x-wx-openid': P[k].openid } : {}, body: { code } });
const codeOf = async (k) => (await db.query('SELECT beta_code FROM users WHERE id = $1', [P[k].id])).rows[0].beta_code;

// ───────── A · 更低档 ─────────
let r = await redeem('review', 'DEMO2026');
check('A1 审核码的人兑普通码 → valid:true + kept（老前端只认 valid，别让它当成码无效）', r.body && r.body.valid === true && r.body.kept === true, JSON.stringify(r.body));
check('A2 如实说「你现在的码额度更高」', r.body && /额度更高/.test(r.body.message || ''), r.body && r.body.message);
check('A3 身上的码没被换掉（不再掉成 6 张）', (await codeOf('review')) === 'DEMOREVIEW');
r = await redeem('vip', 'DEMOAMB');
check('A4 合伙人兑大使码 → 不降（合伙人会动版 5 次 > 大使 3 次）', r.body && r.body.kept === true && (await codeOf('vip')) === 'DEMOVIP', JSON.stringify(r.body));
// 复核补（2026-09-19）：生成额度不换，但带人名额照老规矩 GREATEST 补——大使码的用处就是「能带 20 人」。
r = await redeem('review', 'DEMOAMB');
const invReview = (await db.query('SELECT invite_quota FROM users WHERE id = $1', [P.review.id])).rows[0].invite_quota;
check('A5 审核码的人兑大使码 → kept、码不换，带人名额照样补到 20', r.body && r.body.kept === true && (await codeOf('review')) === 'DEMOREVIEW' && Number(invReview) === 20, `${JSON.stringify(r.body)} invite_quota=${invReview}`);

// ───────── B · 同档 ─────────
r = await redeem('review', 'DEMOTEST');
check('B1 同档别的码 → kept +「和你现在的一样」', r.body && r.body.valid === true && r.body.kept === true && /一样/.test(r.body.message || ''), JSON.stringify(r.body));
check('B2 码没换', (await codeOf('review')) === 'DEMOREVIEW');
r = await redeem('dflt', 'DEMO2026');
check('B3 冷启动拿同一个码再兑一次 → kept，不改库', r.body && r.body.kept === true && (await codeOf('dflt')) === 'DEMO2026', JSON.stringify(r.body));

// ───────── C · 更高档 ─────────
r = await redeem('free', 'DEMO2026');
check('C1 新朋友兑普通码 → 照常升档（没有 kept）', r.body && r.body.valid === true && !r.body.kept && (await codeOf('free')) === 'DEMO2026', JSON.stringify(r.body));
r = await redeem('dflt', 'DEMOREVIEW');
check('C2 普通码的人兑审核码 → 升', r.body && !r.body.kept && (await codeOf('dflt')) === 'DEMOREVIEW', JSON.stringify(r.body));
const inv = (await db.query('SELECT invite_quota FROM users WHERE id = $1', [P.dflt.id])).rows[0].invite_quota;
check('C3 邀请名额照老规矩只升不降', Number(inv) >= 5, `invite_quota=${inv}`);
r = await redeem('amb', 'DEMOVIP');
check('C4 大使兑合伙人码 → 升（会动版 3→5）', r.body && !r.body.kept && (await codeOf('amb')) === 'DEMOVIP', JSON.stringify(r.body));

// ───────── D · 调试码 ─────────
r = await redeem('devIn', 'DEMOREVIEW');
check('D1 名单上的调试码主人兑审核码 → 不降（无限 > 20 张）', r.body && r.body.kept === true && (await codeOf('devIn')) === 'DEVZZ9TEST0919', JSON.stringify(r.body));
r = await redeem('devOut', 'DEMOREVIEW');
check('D2 带调试码却不在名单（实际按 default）→ 兑审核码照常升', r.body && !r.body.kept && (await codeOf('devOut')) === 'DEMOREVIEW', JSON.stringify(r.body));

// ───────── E · 已作废的老调试码 ─────────
r = await redeem('legacy', 'DEMO2026');
check('E1 身上是作废的老调试码（按 default 算）兑普通码 → 同档 kept', r.body && r.body.kept === true && /一样/.test(r.body.message || ''), JSON.stringify(r.body));
r = await redeem('legacy', 'DEMOVIP');
check('E2 再兑合伙人码 → 升', r.body && !r.body.kept && (await codeOf('legacy')) === 'DEMOVIP', JSON.stringify(r.body));

// ───────── F · free 档上线前的老伙伴 ─────────
r = await redeem('old', 'DEMO2026');
check('F1 没记码的老伙伴（本来就按 default）兑普通码 → kept「一样」', r.body && r.body.kept === true && /一样/.test(r.body.message || ''), JSON.stringify(r.body));
check('F2 但码顺手记上了（以后不会因为改配置掉档）', (await codeOf('old')) === 'DEMO2026');

// ───────── G · 老行为不变 ─────────
r = await redeem(null, 'DEMO2026');
check('G1 没登录 → valid:true、没有 kept（只校验不写库）', r.body && r.body.valid === true && !r.body.kept, JSON.stringify(r.body));
r = await redeem('free', 'NOTACODE');
check('G2 码无效 → valid:false', r.body && r.body.valid === false, JSON.stringify(r.body));

// ───────── H · 顺序 ─────────
const order = ['free', 'default', 'ambassador', 'vip', 'review', 'dev'];
let ok = true;
for (let i = 0; i + 1 < order.length; i++) if (compareTiers(order[i + 1], order[i]) !== 1 || compareTiers(order[i], order[i + 1]) !== -1) ok = false;
check('H1 free < default < ambassador < vip < review < dev', ok);
check('H2 同档 = 0；认不出的档按 default', compareTiers('review', 'review') === 0 && compareTiers('whatever', 'default') === 0);

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
