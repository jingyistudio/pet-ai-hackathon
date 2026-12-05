/**
 * 「已挂牌」进公开主页以后，联系方式还是一个字都不多给 —— 吃真文件的单测
 *
 * 跑法：node scripts/test-public-tagged.mjs（要 @electric-sql/pglite；没装就跳过）
 *
 *   家人那份 familyPetView 多了 animUnlocked。这两个只是「有没有牌」一个真假；电话、微信、走丢那份
 *   照旧只走 lost / tagContact 两道门（lib/pet-contact.js）。这里守住：
 *   ① 挂了牌的宠物，路人用分享链接打开 → tagged=true，但回包里没有 tagContact / lost，也找不到主人的电话、微信
 *   ② 没挂牌 → tagged=false
 *   ③ 对照：拿着那块牌扫进来（?tag=）→ 才有 tagContact（证明上面那条不是因为门本来就坏了才没给）
 *   ④ 家人那份带 animUnlocked，同样没有主人的电话、微信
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

const publicApi = (await import(pathToFileURL(ROOT + '/api/pet/public.js').href)).default;
const { saveOwnerContact } = await import(pathToFileURL(ROOT + '/lib/owner.js').href);
const { familyPetView } = await import(pathToFileURL(ROOT + '/lib/pet-access.js').href);
const { getPetById } = await import(pathToFileURL(ROOT + '/lib/pets.js').href);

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
// 回包里任何一层出现这些键 / 这些值，都算多给了
const CONTACT_KEYS = ['phone', 'wechat', 'masked', 'tagContact', 'lost', 'backup', 'ownerPhone'];
function leaks(obj, secrets) {
  const keys = [];
  (function walk(o, path) {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (CONTACT_KEYS.includes(k)) keys.push(path + k);
      walk(o[k], path + k + '.');
    }
  })(obj, '');
  const text = JSON.stringify(obj);
  return keys.concat(secrets.filter((s) => text.includes(s)).map((s) => '值:' + s));
}

// —— 造数据：一个主人（主人信息里有电话、微信）、两只宠物（一只挂了牌、一只没挂）——
const OWNER = '00000000-0000-4000-8000-000000000001';
const OWNER_PHONE = '13800002222', OWNER_WX = 'wx_owner_xyz';
const LOST_PHONE = '13900001111', LOST_WX = 'wx_lost_abc';
await db.query('INSERT INTO users (id) VALUES ($1)', [OWNER]);
await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', 'oTestOwner00000000000000001')`, [OWNER]);
const lostOff = JSON.stringify({ lost: { on: false, phone: LOST_PHONE, wechat: LOST_WX, note: '' } }); // 走丢关着，但以前填过的号还存着
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('pt1', $1, '豆丁丁', 'dog', 'ready', $2::jsonb)`, [OWNER, lostOff]);
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, profile) VALUES ('pt2', $1, '咪咪', 'cat', 'ready', $2::jsonb)`, [OWNER, lostOff]);
await db.query(`INSERT INTO pet_tags (tag_id, status, pet_id, owner_id, bound_at) VALUES ('TAGPT1', 'bound', 'pt1', $1, now())`, [OWNER]);
await saveOwnerContact(OWNER, { phone: OWNER_PHONE, wechat: OWNER_WX });
const SECRETS = [OWNER_PHONE, OWNER_WX, LOST_PHONE, LOST_WX];

// ①
let r = await call(publicApi, { query: { petId: 'pt1' } });
check('① 挂了牌的宠物，路人用分享链接打开 → tagged=true', r.status === 200 && r.body.tagged === true, `status=${r.status}`);
let lk = leaks(r.body, SECRETS);
check('① 回包里没有任何联系方式（tagContact / lost / 电话 / 微信，键和值都查）', lk.length === 0, lk.join(', '));

// ②
r = await call(publicApi, { query: { petId: 'pt2' } });
check('② 没挂牌 → tagged=false', r.status === 200 && r.body.tagged === false);
lk = leaks(r.body, SECRETS);
check('② 同样没有任何联系方式', lk.length === 0, lk.join(', '));

// ③ 对照
r = await call(publicApi, { query: { petId: 'pt1', tag: 'TAGPT1' } });
check('③ 对照：拿着那块牌扫进来才有「打给主人」（门本身是好的）', r.status === 200 && !!r.body.tagContact && r.body.tagContact.phone === OWNER_PHONE && r.body.tagged === true);
r = await call(publicApi, { query: { petId: 'pt2', tag: 'TAGPT1' } });
check('③ 拿别家那块牌冒充 → 照旧没有', r.status === 200 && !r.body.tagContact && leaks(r.body, SECRETS).length === 0);

// ④ 家人那份
const fam = familyPetView(await getPetById('pt1'));
const famUn = familyPetView(await getPetById('pt2'));
check('④ 家人那份带 animUnlocked（挂了牌 true、没挂 false）', fam.animUnlocked === true && famUn.animUnlocked === false);
lk = leaks(fam, SECRETS);
check('④ 家人那份也没有主人的电话、微信、走丢那份', lk.length === 0, lk.join(', '));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
