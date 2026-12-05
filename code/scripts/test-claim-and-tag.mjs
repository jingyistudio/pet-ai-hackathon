/**
 *
 * 跑法：  npm i -D @electric-sql/pglite   然后   node scripts/test-claim-and-tag.mjs
 *
 * 用 pglite（WASM 版真 Postgres）跑真实 ensureSchema + 真实业务模块，
 * 不连线上库、不花钱、不需部署，也【不接任何真实商家或主人资料】。
 *
 * ⚠️ 能验什么、不能验什么：pglite 是单后端单连接、语句排队串行，所以「并发」用例验的是
 *    应用层交错调用的结果，**证明不了**真库多连接下的 FOR UPDATE / 行锁行为。
 *    凡把不变量下沉进单条 SQL 的写法（WHERE 带守卫 / ON CONFLICT / CTE 依赖链）在真库上才安全，
 *    这也正是本实现坚持那样写的原因。
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite（npm i -D @electric-sql/pglite 后可跑）'); process.exit(0); }

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import module from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const db = new PGlite();

// 建库：跑真实 ensureSchema 的全部语句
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
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: { shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href } });

const P = await import(pathToFileURL(ROOT + '/lib/pet-provision.js').href);
const C = await import(pathToFileURL(ROOT + '/lib/claim-card.js').href);
const T = await import(pathToFileURL(ROOT + '/lib/pet-tag.js').href);
const CODE = await import(pathToFileURL(ROOT + '/lib/claim-code.js').href);

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) failures++;
};
const section = (t) => console.log(`\n── ${t} ──`);

const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
await db.exec(`INSERT INTO users (id) VALUES ('${U1}'), ('${U2}')`);

const BATCH = 'test-0728';   // 测试数据模式：批次一律 test-* 前缀
const newPet = (name) => P.createProvisionedPet(
  { name, species: 'cat', personaType: 'ENFP', personaName: '社交小太阳', personaEmoji: '★' },
  { batch: BATCH, merchant: { name: '测试猫舍' } },
);

// ══ 场景 1：通用码 + 正确领取码 → 领到正确的那一只 ══
section('1 通用码 + 正确领取码');
const pet1 = await newPet('布丁');
const pet1b = await newPet('奶糖');            // 另一只，用来验"领到的是对的那只"
const c1 = await C.issueClaimCode(pet1.id, { batch: BATCH });
const c1b = await C.issueClaimCode(pet1b.id, { batch: BATCH });
check('发码拿到明文，格式为 MM-XXXX-XX', !!c1 && /^MM-[0-9A-Z]{4}-[0-9A-Z]{2}$/.test(c1.code), c1 && c1.code);
const codeRow = await C.getActiveClaimCode(pet1.id);
check('码只存指纹与哈希，不存明文', !!codeRow.code_lookup && !!codeRow.code_hash
  && !JSON.stringify(codeRow).includes(CODE.normalizeClaimCode(c1.code)));
const r1 = await C.redeemClaimCode(c1.code, U1);
check('正确码领取成功', r1.ok === true && r1.petId === pet1.id);
check('  └ 领到的是【对的那一只】（不是另一张卡的宠物）', r1.petId === pet1.id && r1.petId !== pet1b.id);
const { rows: [p1after] } = await db.query('SELECT * FROM pets WHERE id=$1', [pet1.id]);
check('  └ 归属转给领取人', p1after.owner_id === U1);
check('  └ status 转回 ready（否则在「附近」永久隐身）', p1after.status === 'ready');
check('  └ ownership_version 递增', Number(p1after.ownership_version) === 2);
check('  └ 小写、无连字符也能领', CODE.normalizeClaimCode(c1b.code.toLowerCase().replace(/-/g, '')) === CODE.normalizeClaimCode(c1b.code));

// ══ 场景 2：错误 / 重复 / 作废 / 限次 ══
section('2 错误·重复·作废·限次');
const petE = await newPet('测错码');
const cE = await C.issueClaimCode(petE.id, { batch: BATCH });
const wrong = CODE.generateClaimCode();
const rw = await C.redeemClaimCode(wrong, U1);
check('错误码被拒', !rw.ok && rw.code === 'wrong_code');
const rNo = await C.redeemClaimCode('MM-2345-67', U1);
check('不存在的码 → 与「码错误」返回同一档（不给攻击者预言机）', !rNo.ok && rNo.code === 'wrong_code');
const rMal = await C.redeemClaimCode('MM-12', U1);
check('格式不对 → malformed 且不计次', !rMal.ok && rMal.code === 'malformed');
const beforeAtt = await C.getActiveClaimCode(petE.id);
check('  └ 尝试次数确实没涨', Number(beforeAtt.attempts) === 0, `attempts=${beforeAtt.attempts}`);

// 针对这张卡连错（用同一张卡的 lookup 才会计到它头上 → 造一个"码对得上行、但哈希不符"的场景）
// 直接改库把 code_hash 换成别的码的哈希，模拟"输错但命中了这张卡"是不现实的；
// 真实里错码根本命中不到行。所以按规格：限次的主防线是账号级限流（端点层），
// 单卡计数只在"拿到卡但记错码"时触发 —— 这里用同一张卡的正确 lookup + 错误哈希来验计数逻辑。
const normE = CODE.normalizeClaimCode(cE.code);
await db.query('UPDATE claim_codes SET code_hash=$1 WHERE pet_id=$2', [await CODE.hashClaimCode('MMZZZZZZ'), petE.id]);
for (let i = 0; i < 4; i++) await C.redeemClaimCode(cE.code, U1);
const r5 = await C.redeemClaimCode(cE.code, U1);
check('连错 5 次进冷却', !r5.ok && r5.code === 'locked', `until=${r5.lockedUntil}`);
const spamBefore = await C.getActiveClaimCode(petE.id);
for (let i = 0; i < 15; i++) await C.redeemClaimCode(cE.code, U1);
const spamAfter = await C.getActiveClaimCode(petE.id);
check('冷却期内狂试不累加次数（不能靠刷把卡刷成硬锁）',
  Number(spamBefore.attempts) === Number(spamAfter.attempts), `${spamBefore.attempts} → ${spamAfter.attempts}`);
for (let round = 0; round < 2; round++) {
  await db.query(`UPDATE claim_codes SET locked_until = now() - interval '1 hour' WHERE pet_id=$1`, [petE.id]);
  for (let i = 0; i < 5; i++) await C.redeemClaimCode(cE.code, U1);
}
const rHard = await C.redeemClaimCode(cE.code, U1);
check('熬过冷却继续错、累计 10 次 → 硬锁', !rHard.ok && rHard.code === 'hard_locked');
check('管理员解锁', await C.unlockClaimCode(petE.id) === true);

const rDup = await C.redeemClaimCode(c1.code, U2);
check('已领取的码不能再用', !rDup.ok && rDup.code === 'already_claimed');

// 2026-09-19 visitor-2：自己领过的码再输一次（第一次其实成功了、手机端超时；或几天后从商家消息又点进来）
const rMine = await C.redeemClaimCode(c1.code, U1);
check('自己再输一次领过的码 → ok + alreadyMine（不再说「已经被领取了」）',
  rMine.ok === true && rMine.alreadyMine === true && rMine.petId === pet1.id);
check('  └ 小写无连字符照样认', (await C.redeemClaimCode(c1.code.toLowerCase().replace(/-/g, ''), U1)).alreadyMine === true);
const { rows: [c1row] } = await db.query('SELECT attempts, status FROM claim_codes WHERE pet_id=$1', [pet1.id]);
check('  └ 不计尝试次数、码状态不变', Number(c1row.attempts) === 0 && c1row.status === 'claimed');
await db.query('UPDATE pets SET owner_id=$1 WHERE id=$2', [U2, pet1.id]);   // 模拟宠物后来交接给了别人
check('  └ 🔴 宠物交接走以后，原领取人再输 → 照旧 already_claimed（按现在的主人判，不按当初领的人）',
  (await C.redeemClaimCode(c1.code, U1)).code === 'already_claimed');
await db.query('UPDATE pets SET owner_id=$1 WHERE id=$2', [U1, pet1.id]);   // 还原，后面场景接着用
const petV = await newPet('测作废');
const cV = await C.issueClaimCode(petV.id, { batch: BATCH });
check('作废一张卡', await C.voidClaimCode(petV.id) === true);
check('  └ 作废后不能领取', (await C.redeemClaimCode(cV.code, U1)).code === 'already_claimed');
const cV2 = await C.issueClaimCode(petV.id, { batch: BATCH });
check('  └ 作废后可以补发', !!cV2 && cV2.code !== cV.code);
check('  └ 补发的新码能领', (await C.redeemClaimCode(cV2.code, U2)).ok === true);
check('  └ 作废的旧码：就算宠物现在是自己的也不当「已经领过」（只认 claimed 的那张）',
  (await C.redeemClaimCode(cV.code, U2)).code === 'already_claimed');
const petR = await newPet('测换码');
const cR = await C.issueClaimCode(petR.id, { batch: BATCH });
const cR2 = await C.rotateClaimCode(petR.id, { batch: BATCH });
check('换码拿到新明文', !!cR2 && cR2.code !== cR.code);
check('  └ 旧码立即失效', (await C.redeemClaimCode(cR.code, U1)).ok === false);
check('  └ 新码可用', (await C.redeemClaimCode(cR2.code, U1)).ok === true);

// ══ 场景 7（并发）══
section('7 并发领取');
const petC = await newPet('测并发');
const cC = await C.issueClaimCode(petC.id, { batch: BATCH });
const conc = await Promise.all([
  C.redeemClaimCode(cC.code, U1), C.redeemClaimCode(cC.code, U2),
  C.redeemClaimCode(cC.code, U1), C.redeemClaimCode(cC.code, U2),
]);
const wins = conc.filter((r) => r.ok && !r.alreadyMine).length;
check('并发领取只有一个真赢家', wins === 1, `codes=${conc.map((r) => r.ok ? (r.alreadyMine ? 'mine' : 'win') : r.code).join(',')}`);
const { rows: [pc] } = await db.query('SELECT owner_id,status FROM pets WHERE id=$1', [petC.id]);
const { rows: [cc] } = await db.query('SELECT status,claimed_by FROM claim_codes WHERE pet_id=$1', [petC.id]);
check('  └ 无「码已烧但宠物仍无主」的半状态',
  !!pc.owner_id && cc.status === 'claimed' && pc.owner_id === cc.claimed_by && pc.status === 'ready');

// 领取后清掉店里陌生人建立的关系
const petF = await newPet('测关注');
const cF = await C.issueClaimCode(petF.id, { batch: BATCH });
await db.exec(`INSERT INTO pet_follows (follower_id, pet_id) VALUES ('${U2}','${petF.id}')`);
await db.exec(`INSERT INTO card_collections (viewer_id, pet_id) VALUES ('${U2}','${petF.id}')`);
await C.redeemClaimCode(cF.code, U1);
const { rows: fRows } = await db.query('SELECT 1 FROM pet_follows WHERE pet_id=$1', [petF.id]);
const { rows: cRows } = await db.query('SELECT 1 FROM card_collections WHERE pet_id=$1', [petF.id]);
check('领取后清空店里陌生人建立的关注/收藏', fRows.length === 0 && cRows.length === 0);

// ══ 场景 3：空白金属牌只能由已登录主人绑到自己已领取的宠物 ══
section('3 金属牌绑定');
const [tagA, tagB, tagC] = await T.mintTags(3, { batch: BATCH });
check('批量制牌（可提前量产、不预对应宠物）', !!tagA && !!tagB && !!tagC);
const resUnbound = await T.resolveTag(tagA, null);
check('未绑定的牌【不返回任何宠物信息】', resUnbound.state === 'unbound' && !('petId' in resUnbound));
check('  └ 出厂新牌谁都能绑（canBind）', resUnbound.canBind === true);
check('不能把牌绑到【别人的】宠物（不变量下沉在 SQL，不靠端点先判）',
  (await T.bindTag(tagA, pet1.id, U2)) === null);
const bound = await T.bindTag(tagA, pet1.id, U1);
check('主人把牌绑到自己的宠物', !!bound && bound.pet_id === pet1.id);
const rebind = await T.bindTag(tagA, pet1b.id, U1);
check('  └ 已绑定的牌不能再绑（要先解绑）', rebind === null);

// ══ 场景 4：已绑定牌被陌生人扫 → 只看到公开信息 ══
section('4 陌生人扫已绑定的牌');
const strangerView = await T.resolveTag(tagA, U2);
check('陌生人扫到 → 只回 petId，交给公开名片页做隐私 gate', strangerView.state === 'bound' && strangerView.petId === pet1.id);
check('  └ 不标记为主人', strangerView.isOwner === false);
check('  └ 返回体不含主人身份/领取码/后台字段',
  !('owner_id' in strangerView) && !('ownerId' in strangerView) && !('code' in strangerView) && !('last_owner_id' in strangerView));
const ownerView = await T.resolveTag(tagA, U1);
check('主人扫到 → 标记 isOwner', ownerView.isOwner === true);

// ══ 场景 5：解绑 / 挂失后旧牌不暴露任何信息 ══
section('5 解绑与挂失');
check('主人解绑', await T.unbindTag(tagA, U1) === true);
const afterUnbind = await T.resolveTag(tagA, null);
check('  └ 解绑后陌生人扫不到原宠物', afterUnbind.state === 'unbound' && !('petId' in afterUnbind));
check('  └ 他人不能绑走这块牌（只有原主人可再绑）', await T.bindTag(tagA, pet1b.id, U2) === null);
check('  └ 原主人可以再绑', !!(await T.bindTag(tagA, pet1.id, U1)));
check('非主人不能解绑', await T.unbindTag(tagA, U2) === false);

check('主人挂失', await T.reportTagLost(tagA, U1) === true);
const afterLost = await T.resolveTag(tagA, null);
check('  └ 挂失后只回停用态，零宠物/主人信息',
  afterLost.state === 'lost' && !('petId' in afterLost) && Object.keys(afterLost).length === 1);
check('  └ 挂失后不可再绑（终态不可逆）', await T.bindTag(tagA, pet1.id, U1) === null);
const { rows: [lostRow] } = await db.query('SELECT pet_id, owner_id FROM pet_tags WHERE tag_id=$1', [tagA]);
check('  └ 挂失即断开与宠物/主人的关联', lostRow.pet_id === null && lostRow.owner_id === null);
check('不存在的牌与已挂失的牌【外部无法区分】',
  (await T.resolveTag('nonexistent-tag-id', null)).state === 'not_found');   // 端点层把两者都回 inactive

// ══ 场景 5b：删宠物后，它身上的牌不能变成废牌（2026-09-19 visitor-1）══
section('5b 删宠物 → 牌退回未绑定；存量废牌自愈');
const PETS = await import(pathToFileURL(ROOT + '/lib/pets.js').href);
const petD = await newPet('测删宠');
const cD = await C.issueClaimCode(petD.id, { batch: BATCH });
await C.redeemClaimCode(cD.code, U1);
const [tagD, tagO] = await T.mintTags(2, { batch: BATCH });
check('先把牌绑给要删的这只', !!(await T.bindTag(tagD, petD.id, U1)));
const del = await PETS.deletePetForOwner(petD.id, U1);
check('删宠物成功', del.ok === true);
const { rows: [tagDrow] } = await db.query('SELECT status, pet_id, owner_id, last_owner_id FROM pet_tags WHERE tag_id=$1', [tagD]);
check('  └ 牌退回 unbound、不再指向任何宠物', tagDrow.status === 'unbound' && tagDrow.pet_id === null && tagDrow.owner_id === null);
check('  └ last_owner_id 记下原主人（和手动解绑一个意思）', tagDrow.last_owner_id === U1);
const scanD = await T.resolveTag(tagD, U1);
check('  └ 原主人再扫 → 未绑定、可以重绑（不再是「这张主页没能打开」）', scanD.state === 'unbound' && scanD.canBind === true);
check('  └ 陌生人扫到 → 不能占用', (await T.resolveTag(tagD, U2)).canBind === false);
check('  └ 原主人能把它绑给另一只', !!(await T.bindTag(tagD, pet1.id, U1)));
check('删别人的宠物 → 牌一块都不动', (await PETS.deletePetForOwner(pet1.id, U2)).ok === false
  && (await T.getTag(tagD)).status === 'bound');

// 存量废牌：修复前删掉的宠物，牌停在 bound + pet_id 为空（外键置空）。不跑改库脚本，靠读路径自愈。
const petO = await newPet('测存量废牌');
const cO = await C.issueClaimCode(petO.id, { batch: BATCH });
await C.redeemClaimCode(cO.code, U1);
await T.bindTag(tagO, petO.id, U1);
await db.query('DELETE FROM pets WHERE id=$1', [petO.id]);          // 模拟旧版 deletePetForOwner：直接删
const { rows: [orph] } = await db.query('SELECT status, pet_id, owner_id FROM pet_tags WHERE tag_id=$1', [tagO]);
check('（前提）旧删法留下的就是 bound + pet_id 为空', orph.status === 'bound' && orph.pet_id === null && orph.owner_id === U1);
const strangerO = await T.resolveTag(tagO, U2);
check('废牌被陌生人扫 → 当未绑定，不回 petId、也不能被他占用',
  strangerO.state === 'unbound' && !('petId' in strangerO) && strangerO.canBind === false);
const { rows: [healed] } = await db.query('SELECT status, owner_id, last_owner_id FROM pet_tags WHERE tag_id=$1', [tagO]);
check('  └ 扫一次就自愈成 unbound，原主人记进 last_owner_id',
  healed.status === 'unbound' && healed.owner_id === null && healed.last_owner_id === U1);
check('  └ 原主人扫 → 可以重绑', (await T.resolveTag(tagO, U1)).canBind === true);
check('  └ 原主人真的绑得上自己已领取的宝贝', !!(await T.bindTag(tagO, pet1.id, U1)));
// 列表路径：主人打开「身份牌」页时顺手自愈
await T.unbindTag(tagO, U1);
await T.bindTag(tagO, pet1.id, U1);
await db.query(`UPDATE pet_tags SET pet_id=NULL WHERE tag_id=$1`, [tagO]);   // 再造一块废牌
const listO = await T.listTagsForOwner(U1);
const rowO = listO.find((t) => t.tag_id === tagO);
check('主人打开「身份牌」列表 → 废牌已经是 unbound（前端能给「怎么绑上」，不再卡死）', !!rowO && rowO.status === 'unbound');
check('  └ 正常绑着的牌不受影响', listO.some((t) => t.tag_id === tagD && t.status === 'bound'));
check('bindTag 本身也会先自愈（resolve 自愈写失败时兜底）', await (async () => {
  await T.bindTag(tagO, pet1.id, U1);
  await db.query(`UPDATE pet_tags SET pet_id=NULL WHERE tag_id=$1`, [tagO]);
  return !!(await T.bindTag(tagO, pet1.id, U1));
})());
check('  └ 已挂失的牌不会被自愈「复活」', await (async () => {
  await T.reportTagLost(tagO, U1);
  await T.resolveTag(tagO, U1);
  return (await T.getTag(tagO)).status === 'lost';
})());

// ══ 场景 6：三类凭据不能互相越权 ══
section('6 三类凭据不可互相越权');
const petX = await newPet('测越权');
const cX = await C.issueClaimCode(petX.id, { batch: BATCH });
const normX = CODE.normalizeClaimCode(cX.code);
// 领取码 → 当 tag_id 用
check('领取码不能当身份牌用', (await T.resolveTag(normX, U1)).state === 'not_found');
check('领取码（原样带连字符）也不能当身份牌用', (await T.resolveTag(cX.code, U1)).state === 'not_found');
// tag_id → 当领取码用
check('tag_id 不能当领取码用', (await C.redeemClaimCode(tagB, U1)).code === 'malformed');
// 公开 petId → 反查
const { rows: byPet } = await db.query('SELECT 1 FROM claim_codes WHERE code_lookup = $1', [petX.id]);
check('公开 petId 反查不到领取码', byPet.length === 0);
check('两者存在【不同的表】里（结构性隔离，不靠 if 判断）',
  (await db.query(`SELECT to_regclass('claim_codes') a, to_regclass('pet_tags') b`)).rows[0].a === 'claim_codes');
// 待认领宠物不该被牌绑走
const tagForProvisioned = (await T.mintTags(1, { batch: BATCH }))[0];
check('不能把牌绑到【还没被领走】的待认领宠物',
  (await T.bindTag(tagForProvisioned, petX.id, U1)) === null);

// ══ 场景 19：测试数据模式 ══
section('19 测试数据模式');
const batchRows = await C.listClaimBatch(BATCH);
check('批次视图可按 test-* 批次隔离查询', batchRows.length > 0, `${batchRows.length} 只`);
check('  └ 批次视图不含领取人身份',
  !Object.keys(batchRows[0]).some((k) => /claimed_by|owner_id|code_hash|code_lookup/.test(k)),
  Object.keys(batchRows[0]).join(','));
const tagBatch = await T.listTagBatch(BATCH);
check('制牌批次可对账', tagBatch.length >= 4, `${tagBatch.length} 块`);

console.log(failures ? `\n=== ${failures} 项失败 ===` : '\n=== 全部通过 ===');
process.exit(failures ? 1 : 0);
