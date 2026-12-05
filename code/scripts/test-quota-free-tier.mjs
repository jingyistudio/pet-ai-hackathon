/**
 * lib/quota.js「前 3 只宠物免费 + 共享 2 次改样子」新逻辑的端到端验证（2026-07-29）。
 *
 * 跑法：  npm i -D @electric-sql/pglite   然后   node scripts/test-quota-free-tier.mjs
 *
 * 用 pglite（WASM 版真 Postgres）跑真实的 ensureSchema + 真实的 lib/quota.js，验证：
 *   ① free 档「前 3 只宠物第一次免费」与「共享 2 次改样子」两个池子互不干扰
 *   ② 第 4 只及以后新宠物的第一张，正确落回「改样子」共享池子
 *   ③ 退款退对池子（usedFreeCreate 标记），不会把两个计数搞混
 *   ④ 有码用户（default/dev 等）完全走老路径，新逻辑对他们零影响
 *
 * 同 scripts/test-provision.mjs 的免责声明：pglite 单连接串行，验的是应用层逻辑正确性，
 * 不是真实多连接并发下的行为——本模块的原子性靠 SQL 里的 WHERE 守卫，真库上才谈并发安全。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// —— 建库：跑真实 ensureSchema 的全部语句（跟 test-provision.mjs 同一招）——
const src = readFileSync(ROOT + '/lib/db.js', 'utf8');
const body = src.slice(src.indexOf('export async function ensureSchema'), src.indexOf('schemaReady = true'));
const re = /await\s+exec\(\s*(`([\s\S]*?)`|'([^']*?)'|"([^"]*?)")\s*\)/g;
let m; const stmts = [];
while ((m = re.exec(body))) stmts.push((m[2] ?? m[3] ?? m[4]).trim());
for (const s of stmts) await db.exec(s);

// —— 用 loader 把 lib/db.js 替换成 pglite 版 ——
const shim = `
const __db = globalThis.__PGLITE__;
function tag(strings, ...values) {
  let text = ''; strings.forEach((s, i) => { text += s; if (i < values.length) text += '$' + (i + 1); });
  return __db.query(text, values).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
}
tag.query = (text, params) => __db.query(text, params || []).then(r => ({ rows: r.rows, rowCount: r.rows.length }));
export const sql = tag;
export async function ensureSchema() {}
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: { shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href } });

// dev 档（无限）照线上的配法来：码只认环境变量 DEV_BETA_CODES（lib/quota.js 里写死的老码 08-16 已作废清空），
//   外加第二道门——人名单 DEV_QUOTA_OPENIDS。码用一个只在这里存在的假码，别把真码或已作废的老码写进测试。
const TEST_DEV_CODE = 'TEST-ONLY-DEV-CODE';
const TEST_DEV_OPENID = 'o_test_dev_openid';
process.env.DEV_BETA_CODES = TEST_DEV_CODE;
process.env.DEV_QUOTA_OPENIDS = TEST_DEV_OPENID;

const Q = await import(pathToFileURL(ROOT + '/lib/quota.js').href);

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) failures++;
};

const mkUser = async (id, betaCode) => {
  await db.exec(`INSERT INTO users (id, beta_code) VALUES ('${id}', ${betaCode ? `'${betaCode}'` : 'NULL'})`);
};

// ═══ ① free 档：前 3 只新宠物第一次生成，各自走独立的免费池子 ═══
const U1 = '11111111-1111-1111-1111-111111111111';
await mkUser(U1, null); // 没兑过码 = free 档

const c1 = await Q.consumeImageQuota(U1, { isNewPetFirstShot: true });
check('第1只宠物·第一次生成成功', c1.ok && c1.usedFreeCreate === true, `count=${c1.count}/${c1.limit}`);
const c2 = await Q.consumeImageQuota(U1, { isNewPetFirstShot: true });
check('第2只宠物·第一次生成成功', c2.ok && c2.usedFreeCreate === true, `count=${c2.count}/${c2.limit}`);
const c3 = await Q.consumeImageQuota(U1, { isNewPetFirstShot: true });
check('第3只宠物·第一次生成成功', c3.ok && c3.usedFreeCreate === true, `count=${c3.count}/${c3.limit}`);

// ═══ ② 第 4 只新宠物的第一张，落回「改样子」共享池子（不是直接拒绝）══
const c4 = await Q.consumeImageQuota(U1, { isNewPetFirstShot: true });
check('第4只宠物·第一次生成仍然成功(落回改样子池子)', c4.ok && c4.usedFreeCreate === false, `count=${c4.count}/${c4.limit}`);

// 这时改样子池子(limit=2)已经被第4只吃掉1个，只剩1个了
const c5 = await Q.consumeImageQuota(U1, { isNewPetFirstShot: false }); // 比如给第1只改样子
check('改样子共享池子还能再用1次', c5.ok && c5.usedFreeCreate === false, `count=${c5.count}/${c5.limit}`);

// 两个池子现在都空了：3个免费额度用完 + 2个改样子额度用完
const c6 = await Q.consumeImageQuota(U1, { isNewPetFirstShot: true }); // 想建第5只
check('免费+改样子都用完·第5只宠物被拦', !c6.ok && c6.status === 'limit' && c6.tier === 'free');
const c7 = await Q.consumeImageQuota(U1, { isNewPetFirstShot: false }); // 想再改样子
check('  └ 改样子也被拦(同一个池子)', !c7.ok && c7.status === 'limit');

// ═══ ③ 退款退对池子，不会互相污染 ═══
const U2 = '22222222-2222-2222-2222-222222222222';
await mkUser(U2, null);
const g1 = await Q.consumeImageQuota(U2, { isNewPetFirstShot: true });
check('U2·第一次生成(免费池子)', g1.ok && g1.usedFreeCreate === true);
await Q.refundImageQuota(U2, g1.usedFreeCreate); // 模拟生成失败，退款
const g1b = await Q.consumeImageQuota(U2, { isNewPetFirstShot: true });
check('退款正确退回免费池子(不是改样子池子)·还能再用', g1b.ok && g1b.usedFreeCreate === true, `count=${g1b.count}`);

const g2 = await Q.consumeImageQuota(U2, { isNewPetFirstShot: false }); // 改样子
check('U2·改样子(共享池子)', g2.ok && g2.usedFreeCreate === false);
await Q.refundImageQuota(U2, g2.usedFreeCreate); // 退款
const g2b = await Q.consumeImageQuota(U2, { isNewPetFirstShot: false });
check('退款正确退回改样子池子·还能再用', g2b.ok && g2b.usedFreeCreate === false, `count=${g2b.count}`);

// ═══ ④ 有码用户完全走老路径，新逻辑零影响（这是最重要的回归检查）══
const U3 = '33333333-3333-3333-3333-333333333333';
await mkUser(U3, 'DEMO2026'); // default 档，image 上限 6
for (let i = 1; i <= 6; i++) {
  const r = await Q.consumeImageQuota(U3, { isNewPetFirstShot: true }); // 即使传 true，有码用户也不该走免费池子
  check(`有码用户(default档)第${i}次生成成功·未使用免费池子`, r.ok && r.usedFreeCreate === false && r.tier === 'default', `count=${r.count}/${r.limit}`);
}
const r7 = await Q.consumeImageQuota(U3, { isNewPetFirstShot: true });
check('有码用户(default档)第7次(超出6张上限)被拦', !r7.ok && r7.status === 'limit');

// ═══ ⑤ dev 档(无限)：isNewPetFirstShot 不影响、不自增任何计数 ═══
const U4 = '44444444-4444-4444-4444-444444444444';
await mkUser(U4, TEST_DEV_CODE);
await db.exec(`INSERT INTO user_identities (user_id, provider, provider_uid) VALUES ('${U4}', 'wx-openid', '${TEST_DEV_OPENID}')`); // 在人名单上
const d1 = await Q.consumeImageQuota(U4, { isNewPetFirstShot: true });
check('dev档·无限放行', d1.ok && d1.unlimited === true && d1.usedFreeCreate === false);

// ═══ ⑥ 不传 isNewPetFirstShot(旧调用方式，向后兼容)也不能炸 ═══
const U5 = '55555555-5555-5555-5555-555555555555';
await mkUser(U5, null);
const e1 = await Q.consumeImageQuota(U5); // 不传第二参数
check('不传 opts 参数不报错·按改样子池子算', e1.ok && e1.usedFreeCreate === false, `count=${e1.count}/${e1.limit}`);

const TEST_ADMIN_OPENID = 'o_test_admin_openid';
process.env.ADMIN_OPENIDS = `someone_else_openid, ${TEST_ADMIN_OPENID}`;
const U6 = '66666666-6666-6666-6666-666666666666';
await mkUser(U6, 'DEMODEV');
const imgCount = async (id) => Number((await db.query(`SELECT COALESCE(image_gen_count,0) AS c FROM users WHERE id = '${id}'`)).rows[0].c);
for (let i = 1; i <= 8; i++) await Q.consumeImageQuota(U6, { openid: TEST_ADMIN_OPENID });
const a1 = await Q.consumeImageQuota(U6, { openid: TEST_ADMIN_OPENID });
check('管理员·出图无限（第 9 次还放行、一次都不记）', a1.ok && a1.unlimited === true && (await imgCount(U6)) === 0, `count=${await imgCount(U6)}`);
const a2 = await Q.consumeImageQuota(U6, { openid: 'o_not_admin_openid' });
check('同一个号、不在名单的身份 → 照码算（老码作废=default 档，会记次数）', a2.ok && a2.unlimited === false && a2.tier === 'default' && (await imgCount(U6)) === 1);
check('管理员·会动版无限', (await Q.videoQuotaForUser(U6, TEST_ADMIN_OPENID)).unlimited === true);
const v2 = await Q.videoQuotaForUser(U6);
check('不传身份（旧调用方式）→ 照码算，会动版 2 次', v2.unlimited === false && v2.limit === 2, JSON.stringify(v2));
process.env.ADMIN_OPENIDS = '';
check('名单没配 → 谁都不是管理员（绝不默认放开）', (await Q.videoQuotaForUser(U6, TEST_ADMIN_OPENID)).unlimited === false);

// ═══ ⑧ /api/me 显示和真闸门同一套（generationQuotaFor）═══
process.env.ADMIN_OPENIDS = TEST_ADMIN_OPENID;
const row6 = (await db.query(`SELECT beta_code, created_at FROM users WHERE id = '${U6}'`)).rows[0];
const s6 = Q.generationQuotaFor(row6, TEST_ADMIN_OPENID);
check('显示·管理员 → 出图 / 会动版都无限', !Number.isFinite(s6.image) && !Number.isFinite(s6.video));
check('显示·管理员的邀请名额照码算（无限只管生成）', s6.invite === 5, `invite=${s6.invite}`);
check('显示·不是管理员 → 照码算（default 会动版 2 次）', Q.generationQuotaFor(row6, 'o_not_admin_openid').video === 2);
const row4 = { beta_code: TEST_DEV_CODE };
check('显示·调试码 + 在人名单 → 无限', !Number.isFinite(Q.generationQuotaFor(row4, TEST_DEV_OPENID).video));
check('显示·调试码 + 不在人名单 → 普通档 2 次（和真闸门一致，不再虚高）', Q.generationQuotaFor(row4, 'o_someone_else_openid').video === 2);
check('显示·调试码 + 没带身份（网页登录）→ 照旧', !Number.isFinite(Q.generationQuotaFor(row4, null).video));
process.env.ADMIN_OPENIDS = '';

console.log(failures === 0 ? '\n=== 全部通过 ===' : `\n=== ${failures} 项失败 ===`);
process.exit(failures === 0 ? 0 : 1);
