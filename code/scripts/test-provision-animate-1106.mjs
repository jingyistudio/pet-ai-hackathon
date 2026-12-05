/**
 *   A1 管理员 → 还没领走的宠物：呼吸、本领都不再 403（走到后面的闸：没加工厂 / 还没有呼吸）
 *   A2 普通用户 → 还没领走的宠物：照旧 403
 *   A3 管理员 → 别人已经领走的宠物：照旧 403（例外只给没有主人的）
 *   A4 主人自己 → 自己的宠物：照旧能走（不受影响）
 *   A5 查得出是管理员做的：派单记 anim_admin_provision（user_id＝管理员）；每段 skill_clip_made 照旧记、payload.by 标 admin_provision；有主人的标 owner
 * 🔴 不连线上库、不真调加工厂（PETVIDEO_WORKER_URL 不设）。跑法：node scripts/test-provision-animate-1106.mjs
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch (e) { console.error('缺 @electric-sql/pglite（npm i 后再跑）'); process.exit(1); }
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
const ADMIN = ['f3000000-0000-4000-8000-0000000000aa', 'oOriginAdminAbCdEfGh0A'];
process.env.SOURCE_GATE = 'off';
process.env.ADMIN_OPENIDS = ADMIN[1];
process.env.SOCIAL_LAUNCHED = 'true';
delete process.env.SOCIAL_SLIM;
delete process.env.ARK_API_KEY;
delete process.env.PET_REPLY_ENABLED;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('weixin.qq.com')) {
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', result: { suggest: 'pass', label: 100 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(url, opts);
};
const videoApi = (await import(pathToFileURL(ROOT + '/api/genai/video.js').href)).default;
const skillApi = (await import(pathToFileURL(ROOT + '/api/genai/skill.js').href)).default;
const P = await import(pathToFileURL(ROOT + '/lib/pet-provision.js').href);
delete process.env.PETVIDEO_WORKER_URL;

function call(handler, { method = 'GET', query = {}, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, _h: {}, setHeader(k, v) { this._h[k] = v; }, getHeader(k) { return this._h[k]; },
      status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { let b = null; try { b = d ? JSON.parse(d) : null; } catch (e) { b = d; } resolve({ status: this.statusCode, body: b }); return this; } };
    const req = { method, query, headers: Object.assign({ host: 'localhost' }, headers), url: '/', body };
    Promise.resolve().then(() => handler(req, res)).catch((e) => resolve({ status: 'throw', body: String((e && e.stack) || e) }));
  });
}
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const U = { A: ['f3000000-0000-4000-8000-000000000011', 'oAnimUserAbCdEfGhIj11'], ADMIN };
for (const [id, openid] of Object.values(U)) {
  await db.query('INSERT INTO users (id) VALUES ($1)', [id]);
  await db.query(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ($1, 'wx-openid', $2)`, [id, openid]);
}
const H = (w) => ({ 'x-wx-openid': U[w][1] });
const prov = await P.createProvisionedPet({ name: '五仁', species: 'cat', personaType: 'ENTP', personaName: '鬼点子大王', personaEmoji: '★', imageUrl: 'https://cos.example.com/pets/wr.png' }, { batch: 'test-anim-1106' });
await db.query(`INSERT INTO pets (id, owner_id, name, species, status, image_url) VALUES ('pet_owned_x', $1, '别人家', 'cat', 'ready', 'https://cos.example.com/pets/x.png')`, [U.A[0]]);
const img = 'https://cos.example.com/pets/wr.png';

const v1 = await call(videoApi, { method: 'POST', headers: H('ADMIN'), body: { petId: prov.id, imageUrl: img } });
const s1 = await call(skillApi, { method: 'POST', headers: H('ADMIN'), body: { petId: prov.id, skills: ['握手', '击掌'] } });
check('A1 管理员 → 没领走的：呼吸不再 403', v1.status !== 403 && v1.status !== 'throw', String(v1.status) + ' ' + JSON.stringify(v1.body).slice(0, 120));
check('A1 管理员 → 没领走的：本领不再 403（停在「先要有呼吸」）', s1.status === 200 && s1.body && s1.body.status === 'need_idle', String(s1.status) + ' ' + JSON.stringify(s1.body).slice(0, 120));
const v2 = await call(videoApi, { method: 'POST', headers: H('A'), body: { petId: prov.id, imageUrl: img } });
const s2 = await call(skillApi, { method: 'POST', headers: H('A'), body: { petId: prov.id } });
check('A2 普通用户 → 没领走的：照旧 403', v2.status === 403 && s2.status === 403, v2.status + ' / ' + s2.status);
const v3 = await call(videoApi, { method: 'POST', headers: H('ADMIN'), body: { petId: 'pet_owned_x', imageUrl: 'https://cos.example.com/pets/x.png' } });
const s3 = await call(skillApi, { method: 'POST', headers: H('ADMIN'), body: { petId: 'pet_owned_x' } });
check('A3 管理员 → 别人已领走的：照旧 403', v3.status === 403 && s3.status === 403, v3.status + ' / ' + s3.status);
const v4 = await call(videoApi, { method: 'POST', headers: H('A'), body: { petId: 'pet_owned_x', imageUrl: 'https://cos.example.com/pets/x.png' } });
check('A4 主人自己 → 自己的：照旧不是 403', v4.status !== 403 && v4.status !== 'throw', String(v4.status) + ' ' + JSON.stringify(v4.body).slice(0, 120));

// A5
const SA = await import(pathToFileURL(ROOT + '/lib/skill-anim.js').href);
const evs = (await db.query(`SELECT pet_id, user_id, payload FROM events WHERE event_name = 'anim_admin_provision' ORDER BY created_at`)).rows;
check('A5 管理员替没领走的派呼吸：记一条 anim_admin_provision，user_id＝管理员', evs.length === 1 && evs[0].pet_id === prov.id && evs[0].user_id === ADMIN[0] && evs[0].payload.kind === 'idle', JSON.stringify(evs));
await SA.logSkillClips(prov.id, null, { 握手: { webp: 'https://cos.example.com/s/a.webp', gif: 'https://cos.example.com/s/a.gif' } }, {});
await SA.logSkillClips('pet_owned_x', U.A[0], { 击掌: { webp: 'https://cos.example.com/s/b.webp', gif: 'https://cos.example.com/s/b.gif' } }, {});
const made = (await db.query(`SELECT pet_id, user_id, payload FROM events WHERE event_name = 'skill_clip_made' ORDER BY created_at`)).rows;
const mProv = made.find((r) => r.pet_id === prov.id), mOwn = made.find((r) => r.pet_id === 'pet_owned_x');
check('A5 没领走的那只：skill_clip_made 照旧记，标 by=admin_provision', mProv && mProv.payload.by === 'admin_provision' && mProv.payload.skill === '握手', JSON.stringify(mProv));
check('A5 有主人的：skill_clip_made 记在主人名下，标 by=owner', mOwn && mOwn.user_id === U.A[0] && mOwn.payload.by === 'owner', JSON.stringify(mOwn));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
