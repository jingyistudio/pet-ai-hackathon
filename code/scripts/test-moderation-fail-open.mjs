/**
 *
 * 跑法：  npm i -D @electric-sql/pglite   然后   node scripts/test-moderation-fail-open.mjs
 *
 * 用 pglite（WASM 版真 Postgres）跑真实的 ensureSchema + 真实的 lib/moderation.js / lib/social.js，验证：
 *   ① 用户上传的真实照片(post_image)一插入就能公开展示，不用等审核结果（这是本次改动的核心）
 *   ② 明确命中 fail/risky 的图，仍然会被隐藏——不是"完全不审"，只是不卡显示
 *   ③ 管理后台「待审/未过」tab 依然能看到真正被拒的内容（没有因为放宽展示就丢了这条能力）
 *   ④ AI 生成图(generated_image)的老行为不受影响（本来就是这个规则，现在跟真实照片统一了）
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
`;
globalThis.__PGLITE__ = db;
module.register('./_pglite-loader.mjs', import.meta.url, { data: { shim, targetUrl: pathToFileURL(ROOT + '/lib/db.js').href } });

const Mod = await import(pathToFileURL(ROOT + '/lib/moderation.js').href);
const Social = await import(pathToFileURL(ROOT + '/lib/social.js').href);
await Social.ensureSocial(); // pet_posts 等社交表是懒建的，createPost/adminList 前必须先建表

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) failures++;
};

// —— 造一个用户 + 一只宠物（media_assets/pet_posts 都要挂在真实存在的 pet_id 上）——
const U1 = '11111111-1111-1111-1111-111111111111';
await db.exec(`INSERT INTO users (id) VALUES ('${U1}')`);
await db.exec(`INSERT INTO pets (id, name, species, owner_id) VALUES ('pet-1', '布丁', 'dog', '${U1}')`);

// ═══ ① 用户上传的真实照片：插入即公开(pending 也放行) ═══
await db.exec(`
  INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
  VALUES ('pet-1', '${U1}', 'post_image', 'https://cos/photo-pending.jpg', true, 'pending')
`);
const a1 = await Mod.isPublicImageApproved('pet-1', 'https://cos/photo-pending.jpg');
check('真实照片(pending·还没等到回调)已经能公开展示', a1 === true);

// ═══ ② 明确命中违规的图，仍然被隐藏 ═══
await db.exec(`
  INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
  VALUES ('pet-1', '${U1}', 'post_image', 'https://cos/photo-risky.jpg', true, 'risky')
`);
const a2 = await Mod.isPublicImageApproved('pet-1', 'https://cos/photo-risky.jpg');
check('命中 risky 的照片仍然被隐藏（不是完全不审）', a2 === false);

await db.exec(`
  INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
  VALUES ('pet-1', '${U1}', 'post_image', 'https://cos/photo-fail.jpg', true, 'fail')
`);
const a3 = await Mod.isPublicImageApproved('pet-1', 'https://cos/photo-fail.jpg');
check('检测本身失败(fail)也仍然隐藏（fail-closed 兜底没丢）', a3 === false);

// ═══ ③ 确认 pass / 未跟踪 / 历史豁免(NULL) 都正常展示 ═══
await db.exec(`
  INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
  VALUES ('pet-1', '${U1}', 'post_image', 'https://cos/photo-pass.jpg', true, 'pass')
`);
const a4 = await Mod.isPublicImageApproved('pet-1', 'https://cos/photo-pass.jpg');
check('已确认通过(pass)的照片正常展示', a4 === true);
const a5 = await Mod.isPublicImageApproved('pet-1', 'https://cos/photo-untracked.jpg');
check('完全没跟踪过的图(官方/历史) 正常展示', a5 === true);

// ═══ ④ AI 生成图(generated_image)老行为不受影响 ═══
await db.exec(`
  INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
  VALUES ('pet-1', '${U1}', 'generated_image', 'https://cos/gen-pending.jpg', true, 'pending')
`);
const a6 = await Mod.isPublicImageApproved('pet-1', 'https://cos/gen-pending.jpg');
check('AI 生成图(pending)老行为不变·正常展示', a6 === true);

// ═══ ⑤ 用真实 createPost/getCardPhotos 流程走一遍（不是只测底层函数）══
// 真实流程：先上传(生成 media_assets 追踪行，还没等到回调=pending) → 再发帖引用这张图 URL。
await db.exec(`
  INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
  VALUES ('pet-1', '${U1}', 'post_image', 'https://cos/live-photo.jpg', true, 'pending')
`);
const post = await Social.createPost({
  ownerId: U1, openid: 'wx-open-1', petId: 'pet-1', title: '今天天气真好',
  images: ['https://cos/live-photo.jpg'], text: '带布丁出去玩', tags: [], agreePublic: true, agreeSensitive: true,
});
check('发帖成功·状态直接是 public(不再显示"审核中")', post.status === 'public', `status=${post.status}`);
const cardPhotos = await Social.getCardPhotos('pet-1', [post.id]);
check('访客访问名片(getCardPhotos)能立刻看到这张还在等回调(pending)的照片', !!cardPhotos[post.id], JSON.stringify(cardPhotos));

// ═══ ⑥ 管理后台「待审/未过」依然能看到真正被拒的内容(没有因为放宽展示丢了这个能力) ═══
// 这张图上传时已经被判 risky（模拟"审核回调先到了，结果是违规"）。
await db.exec(`
  INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
  VALUES ('pet-1', '${U1}', 'post_image', 'https://cos/live-photo-2.jpg', true, 'risky')
`);
const post2 = await Social.createPost({
  ownerId: U1, openid: 'wx-open-1', petId: 'pet-1', title: '第二条',
  images: ['https://cos/live-photo-2.jpg'], text: '第二条动态', tags: [], agreePublic: true, agreeSensitive: true,
});
const cardPhotos2 = await Social.getCardPhotos('pet-1', [post2.id]);
check('这条被判 risky 的动态，访客确实看不到（公开展示的红线没破）', !cardPhotos2[post2.id]);
const pendingList = await Social.adminList({ view: 'pending' });
const foundRejected = pendingList.items.some((x) => x.id === post2.id);
check('管理后台「待审/未过」tab 依然能看到这条被判 risky 的动态', foundRejected, `items=${pendingList.items.length}`);
const foundPublicOneNotInList = !pendingList.items.some((x) => x.id === post.id);
check('  └ 而第一条(状态正常/还在等回调)不会出现在这个需要处理的列表里', foundPublicOneNotInList);

console.log(failures === 0 ? '\n=== 全部通过 ===' : `\n=== ${failures} 项失败 ===`);
process.exit(failures === 0 ? 0 : 1);
