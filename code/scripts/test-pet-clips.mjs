// scripts/test-pet-clips.mjs — 本领真动作切片（72 号）：主人和朋友都拿得到、待机和切片是同一套
//   跑：node scripts/test-pet-clips.mjs   零依赖、不连库。
//   由来：2026-09-27 做了 72 号四段（待机 / 握手 / 击掌 / 转圈，同源同位置、首尾帧锚定）；
import assert from 'node:assert';
import fs from 'node:fs';
import { presetClipsFor, adminPresetClipsByName, skillClipsForRow, PRESET_SEED } from '../lib/pet-clips.js';
import { rowToPet } from '../lib/pets.js';
import { ANIM_SKILLS_BY_SPECIES, allowedAnimSkills, filterUnlockedClips, canGenerateVideo, videoGenEnv } from '../lib/pet-unlock.js';

let pass = 0; const fails = [];
function t(name, fn) { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } }
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const ID72 = 'pet_DEMO_72';

t('① 72 号按 petId 配上了：握手 / 击掌 / 转圈，webp + gif 各一份；不配预置待机（用它自己那段，09-29）', () => {
  const c = presetClipsFor(ID72);
  assert.ok(c && c.idle === null, '72 号不该再挂 09-27 那段预置待机——新本领是对着它自己那段出的');
  assert.deepEqual(Object.keys(c.skills).sort(), ['击掌', '握手', '转圈'].sort());
  for (const k of Object.keys(c.skills)) { assert.match(c.skills[k].gif, /\/media\/pets\/72\/72-\w+\.gif\?v4$/); assert.match(c.skills[k].webp, /\.webp\?v4$/); }
});
t('①b 豆丁丁按 petId 配上了：握手 / 击掌 / 趴下 / 转圈（它挑的是握手 / 趴下 / 转圈）；录入台那只同名的不配', () => {
  const c = presetClipsFor('pet_DEMO_ddd');
  assert.ok(c && c.idle === null);
  assert.deepEqual(Object.keys(c.skills).sort(), ['击掌', '握手', '转圈', '趴下'].sort());
  for (const k of Object.keys(c.skills)) assert.match(c.skills[k].gif, /\/media\/pets\/ddd\/ddd-\w+\.gif\?v4$/);
  assert.equal(presetClipsFor('pet_9Mfthke-kB'), null);
});
t('①c 72 号的临时高清替身已经拆掉（09-30 晚批量换高清之后）：库里存什么就给什么，不再特殊照顾', () => {
  const same = 'https://7072-prod-example-0000000000.cos.ap-shanghai.myqcloud.com/pets/idle/muf0drce-2-1790222908878-hq.gif';
  const p = rowToPet({ id: ID72, owner_id: 'o', name: '72号', idle_webp: same.replace('-hq.gif', '.webp'), idle_gif: same, profile: {} });
  assert.equal(p.idleGif, same);
  assert.ok(!fs.existsSync(new URL('../media/pets/72/72-idle-hq.gif', import.meta.url)), '临时替身文件也拿掉了');
});
t('② 别的宠物一概没有（不会串到别人家）', () => {
  assert.equal(presetClipsFor('pet_someone_else'), null);
  assert.equal(adminPresetClipsByName(false, '72号'), null, '不是管理员按名字拿不到');
});
t('③ 本领名和本领清单一字不差（对不上前端就找不到）', () => {
  const src = read('../lib/pet-skills.js');
  for (const k of Object.keys(presetClipsFor(ID72).skills)) assert.ok(src.includes(`'${k}'`), `${k} 不在 lib/pet-skills.js 清单里`);
});
t('④ 待机永远用主人自己那段；绑了牌的狗才带本领切片（10-08 起狗下发 握手 / 击掌 / 转圈 / 趴下）', () => {
  const p = rowToPet({ id: ID72, species: 'dog', tag_bound: true, idle_webp: 'pets/idle/own.webp', idle_gif: 'pets/idle/own.gif', idle_poster: 'pets/idle/own.png' });
  assert.match(p.idleWebp, /own\.webp/); assert.match(p.idleGif, /own\.gif/); assert.match(p.poster, /own\.png/);
  // 72 号的预置切片是 握手 / 击掌 / 转圈；10-08 技能动画批狗的白名单加了击掌、趴下 → 三段都下发（72 号没有趴下那段，不摆）。
  assert.deepEqual(Object.keys(p.skillClips).sort(), ['击掌', '握手', '转圈'].sort());
  assert.equal(p.animUnlocked, true);
});
t('⑤ 没配的宠物：主人自己的会动版照旧、没有本领切片', () => {
  const p = rowToPet({ id: 'pet_x', idle_webp: 'pets/idle/own.webp', idle_gif: 'pets/idle/own.gif', idle_poster: 'pets/idle/own.png' });
  assert.match(p.idleWebp, /own\.webp/); assert.ok(p.poster); assert.equal(p.skillClips, null);
});
t('⑥ 朋友看的公开接口：skillClips 用 getPetById 已过闸的那份（不再直连预置表绕过绑定闸），且跟会动版同一道闸（approved）', () => {
  const src = read('../api/pet/public.js');
  assert.match(src, /skillClips: approved \? \(pet\.skillClips \|\| null\) : null/);
  assert.ok(!/presetClipsFor/.test(src), 'public.js 不许再直接调 presetClipsFor');
});
// 2026-10-19 起片子挂在待机上面一层、按这一段自己的长度放（以前是把待机那张换成片子、一律 10 秒后换回来）——
//   放法的细节（加载好才露、计时、第二次点本机新文件）在 test-clip-play-1019 V1–V3，这里只守接线。
t('⑦ 朋友那页点本领：有切片就放那一段（待机那层不换），不再叠「蹦一下」', () => {
  const src = read('../miniprogram/pages/visitor/visitor.js');
  assert.match(src, /this\._skillClips = \(p\.skillClips/);
  assert.match(src, /if \(clip\) \{\s*this\._playClip\(clip, clipPlayer\.clipMs\(c\)\);\s*\} else \{\s*this\._playReactAnim\('heart'\)/);
  assert.ok(!/'pet\.avatar': clip/.test(src), '待机那层不再换成动作片');
});

t('⑧ 72 号没挑本领（没这个键 / 空数组）：默认握手 / 击掌 / 转圈；主人自己挑过就听主人的；别的宠物不塞', () => {
  assert.deepEqual(rowToPet({ id: ID72, profile: {} }).profile.skills.slice().sort(), ['击掌', '握手', '转圈'].sort());
  assert.deepEqual(rowToPet({ id: ID72, profile: { skills: [] } }).profile.skills.slice().sort(), ['击掌', '握手', '转圈'].sort());
  assert.deepEqual(rowToPet({ id: ID72, profile: { skills: ['坐下'] } }).profile.skills, ['坐下']);
  assert.equal(rowToPet({ id: 'pet_x', profile: {} }).profile.skills, undefined);
  const raw = { birthday: '2026-01-01' };
  rowToPet({ id: ID72, profile: raw });
  assert.equal(raw.skills, undefined, '不许改到库里读出来的原对象');
});

// ── 2026-10-04 · 「会动」按绑定金属身份牌解锁（lib/pet-unlock.js）──────────────────────────
t('⑨ 没绑牌：一段切片都不下发、animUnlocked=false（哪怕预置表里有）；没带 tag_bound 列的查询也按没绑算', () => {
  const p = rowToPet({ id: ID72, species: 'dog', tag_bound: false, profile: {} });
  assert.equal(p.skillClips, null); assert.equal(p.animUnlocked, false);
  assert.equal(rowToPet({ id: ID72, species: 'dog', profile: {} }).skillClips, null, '缺列＝没绑');
});
t('⑩ 物种白名单（10-08 技能动画批）：狗＝握手/击掌/转圈/趴下，猫＝握手/击掌/转圈；兔/仓鼠/鸟/龟/鱼/蜥蜴/other 等全空（只有呼吸，不摆做不出来的技能）', () => {
  assert.deepEqual(allowedAnimSkills('dog'), ['握手', '击掌', '转圈', '趴下']);
  assert.deepEqual(allowedAnimSkills('cat'), ['握手', '击掌', '转圈']);
  for (const s of ['rabbit', 'hamster', 'guineapig', 'chinchilla', 'bird', 'turtle', 'reptile', 'fish', 'other', '', undefined, '哈士奇']) {
    assert.deepEqual(allowedAnimSkills(s), [], `${s} 应为空`);
  }
  const clips = { '握手': { webp: 'a.webp', gif: 'a.gif' }, '转圈': { webp: 'b.webp', gif: 'b.gif' } };
  assert.equal(filterUnlockedClips(clips, 'rabbit', true), null, '兔子绑了牌也不给技能（白名单空）');
  assert.equal(filterUnlockedClips(clips, 'dog', false), null, '没绑不给');
  assert.deepEqual(Object.keys(filterUnlockedClips(clips, 'cat', true)).sort(), ['握手', '转圈'].sort());
  for (const k of Object.keys(ANIM_SKILLS_BY_SPECIES)) {
    for (const name of ANIM_SKILLS_BY_SPECIES[k]) assert.ok(read('../lib/pet-skills.js').includes(`'${name}'`), `${name} 不在 lib/pet-skills.js 本领清单里`);
  }
});
t('⑪ 两份文件缺一份就不下发（安卓不动 webp，只给 webp 就是做不出来的承诺）', () => {
  const r = filterUnlockedClips({ '握手': { webp: 'a.webp', gif: '' }, '转圈': { webp: 'b.webp', gif: 'b.gif' } }, 'dog', true);
  assert.deepEqual(Object.keys(r), ['转圈']);
});
t('⑫ 切片搬库：库里 skill_clips 优先，坏数据 / 没有就回落 PRESET；拼出来的地址带 CACHE_V', () => {
  const stored = { dir: 'pets/zz', skills: { '转圈': 'zz-spin', '握手': 'zz-shake' } };
  const fromDb = rowToPet({ id: 'pet_zz', species: 'cat', tag_bound: true, skill_clips: stored });
  assert.match(fromDb.skillClips['转圈'].gif, /\/media\/pets\/zz\/zz-spin\.gif\?v4$/);
  assert.match(fromDb.skillClips['握手'].webp, /\/media\/pets\/zz\/zz-shake\.webp\?v4$/);
  const asText = rowToPet({ id: 'pet_zz', species: 'cat', tag_bound: true, skill_clips: JSON.stringify(stored) });
  assert.ok(asText.skillClips && asText.skillClips['转圈'], '驱动把 JSONB 回成字符串也能读');
  assert.ok(rowToPet({ id: ID72, species: 'dog', tag_bound: true, skill_clips: { bad: 1 } }).skillClips['转圈'], '坏数据回落 PRESET');
  assert.deepEqual(skillClipsForRow({ id: ID72 }, null), presetClipsFor(ID72).skills, '库里没有＝和原来一样');
  assert.deepEqual(Object.keys(PRESET_SEED).sort(), [ID72, 'pet_DEMO_ddd'].sort(), '存量迁移就这两只');
});
t('⑬ 生成会动的规则：默认按绑定；ENABLED=1 全员放开；KILL=1 全停（管理员除外）', () => {
  const save = { a: process.env.USER_VIDEO_GEN_ENABLED, k: process.env.USER_VIDEO_GEN_KILL };
  try {
    delete process.env.USER_VIDEO_GEN_ENABLED; delete process.env.USER_VIDEO_GEN_KILL;
    assert.equal(canGenerateVideo({ unlimited: false, unlocked: false }), false);
    assert.equal(canGenerateVideo({ unlimited: false, unlocked: true }), true);
    assert.equal(canGenerateVideo({ unlimited: true, unlocked: false }), true, '管理员做 demo');
    process.env.USER_VIDEO_GEN_ENABLED = '1';
    assert.equal(canGenerateVideo({ unlimited: false, unlocked: false }), true);
    process.env.USER_VIDEO_GEN_KILL = '1';
    assert.equal(canGenerateVideo({ unlimited: false, unlocked: true }), false, '总闸压过一切');
    assert.equal(canGenerateVideo({ unlimited: true, unlocked: false }), true, '管理员仍可');
    assert.equal(videoGenEnv().kill, true);
  } finally {
    if (save.a === undefined) delete process.env.USER_VIDEO_GEN_ENABLED; else process.env.USER_VIDEO_GEN_ENABLED = save.a;
    if (save.k === undefined) delete process.env.USER_VIDEO_GEN_KILL; else process.env.USER_VIDEO_GEN_KILL = save.k;
  }
});
t('⑭ 接线：视频闸 / 读宠物 / /api/me / 物种统计 都接上了', () => {
  const v = read('../api/genai/video.js');
  // 2026-10-13 排 bug 3-5：还要这只领过挂牌送的那份（giftClaimed）
  assert.match(v, /if \(!canGenerateVideo\(\{ unlimited, unlocked: pet\.animUnlocked && pet\.giftClaimed !== false \}\)\)/);
  assert.match(v, /status: videoGenEnv\(\)\.kill \? 'disabled' : 'locked'/);
  const pets = read('../lib/pets.js');
  assert.equal((pets.match(/EXISTS \(SELECT 1 FROM pet_tags g WHERE g\.pet_id = p\.id AND g\.status = 'bound'\) AS tag_bound/g) || []).length, 2, 'getPetById + getPetsByOwner 都带 tag_bound');
  const me = read('../api/me/index.js');
  assert.match(me, /p\.videoGenOpen = canGenerateVideo\(/);
  assert.match(me, /filterUnlockedClips\(preset\.skills, p\.species, p\.animUnlocked\)/);
  assert.match(read('../server.js'), /'\/api\/admin\/species-stats': 'api\/admin\/species-stats\.js'/);
  assert.match(read('../lib/db.js'), /ALTER TABLE pets ADD COLUMN IF NOT EXISTS skill_clips JSONB/);
});

console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length) { for (const f of fails) console.error('  ✗ ' + f); process.exit(1); }
