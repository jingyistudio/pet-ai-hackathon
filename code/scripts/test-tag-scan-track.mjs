/**
 * 跑法：node scripts/test-tag-scan-track.mjs     （需要 @electric-sql/pglite；没装会自动跳过）
 *
 *   T1 claim.js 的 tag_scan 埋点带 tagId（读真文件，不手抄）
 *   T2 真实 api/events 收下这条、payload 里存着 tagId（空白牌没有 petId 也照收）
 *   T3 按批次数被扫过几块：events.payload->>'tagId' 连 pet_tags.batch，同一块扫两次只算一块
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
const eventsApi = (await import(pathToFileURL(ROOT + '/api/events/index.js').href)).default;
function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, _h: {}, setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end() { resolve({ status: this.statusCode, body: null }); return this; } };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };

// T1
const claimSrc = readFileSync(ROOT + '/miniprogram/pages/claim/claim.js', 'utf8');
const line = (claimSrc.match(/track\('tag_scan',[^\n]*/) || [''])[0];
check('T1 claim.js 的 tag_scan 埋点带 tagId', /tagId:/.test(line), line.slice(0, 160));

// T2
const U = 'e1000000-0000-4000-8000-000000000001';
await db.query('INSERT INTO users (id) VALUES ($1)', [U]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', 'oScanTrackAbCdEfGhIj01')`, [U]);
for (const [t, b] of [['tagKkAAAAAAAAAAAAAAAAAAA1', '匡匡-1001'], ['tagKkAAAAAAAAAAAAAAAAAAA2', '匡匡-1001'], ['tagKkAAAAAAAAAAAAAAAAAAA3', '匡匡-1001'], ['tagJpAAAAAAAAAAAAAAAAAAA1', '俊鹏-1001']]) {
  await db.query(`INSERT INTO pet_tags (tag_id, status, batch) VALUES ($1, 'unbound', $2)`, [t, b]);
}
const scan = (tagId) => call(eventsApi, { method: 'POST', headers: { 'x-wx-openid': 'oScanTrackAbCdEfGhIj01' }, body: { event: 'tag_scan', payload: { state: 'unbound', petId: '', tagId } } });
const r = await scan('tagKkAAAAAAAAAAAAAAAAAAA1');
check('T2 events 收下了', r.status === 200 || r.status === 201 || r.status === 204, JSON.stringify(r.body).slice(0, 120));
const ev = (await db.query(`SELECT payload FROM events WHERE event_name = 'tag_scan' ORDER BY created_at DESC LIMIT 1`)).rows[0];
check('T2 payload 里存着 tagId', ev && ev.payload && ev.payload.tagId === 'tagKkAAAAAAAAAAAAAAAAAAA1', JSON.stringify(ev && ev.payload));

// T3
await scan('tagKkAAAAAAAAAAAAAAAAAAA1');
await scan('tagKkAAAAAAAAAAAAAAAAAAA2');
await scan('tagJpAAAAAAAAAAAAAAAAAAA1');
const { rows } = await db.query(`
  SELECT g.batch, count(DISTINCT g.tag_id)::int AS scanned
  FROM events e JOIN pet_tags g ON g.tag_id = e.payload->>'tagId'
  WHERE e.event_name = 'tag_scan'
  GROUP BY g.batch ORDER BY g.batch`);
const byBatch = Object.fromEntries(rows.map((x) => [x.batch, x.scanned]));
check('T3 匡匡那批被扫过 2 块（同一块扫两次只算一块）、俊鹏 1 块', byBatch['匡匡-1001'] === 2 && byBatch['俊鹏-1001'] === 1, JSON.stringify(byBatch));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
