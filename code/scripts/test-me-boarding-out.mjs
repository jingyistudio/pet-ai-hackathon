/**
 *
 * 跑法：node scripts/test-me-boarding-out.mjs   （需要 @electric-sql/pglite；没装会自动跳过）
 *
 * 为什么有这个测试：api/me/index.js 这段 08-09 写进来时丢了两对引号——SQL 里 `t.status = active`（该是 'active'）、
 *   兜底名 `r.pet_name || 宝贝`（该是 '宝贝'）。JS 语法照样合法（中文能当变量名），smoke-boot 只加载文件、不跑查询，抓不到；
 *   线上每次都报「没有 active 这一列」，又被 try/catch 吞成空数组 →「我的」页「托人照看中」那一行上线五周一次都没出现过，
 *   没有任何报错。只有真跑一遍查询才看得出来，所以这里用 pglite 跑真实 ensureSchema + 真实 api/me/index.js。
 *
 *   ① 一张开着的卡 → boardingOut 里有它（名字、还剩几天）
 *   ② 作废的、过期的卡 → 不在里面
 *   ③ 宠物没起名字 → 兜底叫「宝贝」，不是抛错把整段吞掉
 *   ④ 别人的卡 → 不在我的列表里
 *
 * ⚠️ 边界：SOURCE_GATE=off（测试里没有微信网关戳，来源闸另有 test:security 管）；pglite 单连接串行。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（同 test-pet-hide）——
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
const initStub = 'export async function ensureReady() {}\nexport default { ensureReady };\n';
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: {
  shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href,
  extra: { [pathToFileURL(ROOT + '/lib/init.js').href]: initStub },
} });

delete process.env.ADMIN_OPENIDS;
process.env.SOURCE_GATE = 'off';

const meApi = (await import(pathToFileURL(ROOT + '/api/me/index.js').href)).default;

// —— 假 req / res（同 test-pet-hide）——
function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, _h: {},
      setHeader(k, v) { this._h[k] = v; },
      getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; },
    };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res))
      .catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

// —— 造数据：我（两只宠物：豆豆、一只没起名的）+ 别人（一只）——
const ME = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const ME_OPENID = 'oTestBoardingOutMeAbCdEfGhIjK1';
await db.query('INSERT INTO users (id) VALUES ($1), ($2)', [ME, OTHER]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [ME, ME_OPENID]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status) VALUES
  ('bo1', $1, '豆豆', 'dog', 'ready'), ('bo2', $1, '', 'cat', 'ready'), ('bo3', $2, '别人家', 'dog', 'ready')`, [ME, OTHER]);
const tok = (t, pet, owner, status, when) => db.query(
  `INSERT INTO boarding_tokens (token, token_hash, pet_id, owner_id, status, expires_at)
   VALUES ($1, $1, $2, $3, $4, now() + $5::interval)`, [t, pet, owner, status, when]);
await tok('k-open-3d', 'bo1', ME, 'active', '3 days');
await tok('k-revoked', 'bo1', ME, 'revoked', '5 days');
await tok('k-expired', 'bo1', ME, 'active', '-1 day');
await tok('k-noname-10d', 'bo2', ME, 'active', '10 days');
await tok('k-other', 'bo3', OTHER, 'active', '2 days');

const r = await call(meApi, { headers: { 'x-wx-openid': ME_OPENID } });
check('/api/me 200', r.status === 200, `status=${r.status}${r.status === 'throw' ? ' ' + String(r.body).slice(0, 300) : ''}`);
const out = (r.body && r.body.boardingOut) || [];
check('① 开着的两张卡都在（作废 / 过期 / 别人的都不在）', out.length === 2, JSON.stringify(out));
check('① 先到期的排前面：豆豆 · 还剩 3 天', out[0] && out[0].petId === 'bo1' && out[0].name === '豆豆' && out[0].daysLeft === 3, JSON.stringify(out[0] || null));
check('③ 没起名字的兜底叫「宝贝」· 还剩 10 天', out[1] && out[1].petId === 'bo2' && out[1].name === '宝贝' && out[1].daysLeft === 10, JSON.stringify(out[1] || null));
check('④ 别人的卡不在我的列表里', !out.some((x) => x.petId === 'bo3'));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
