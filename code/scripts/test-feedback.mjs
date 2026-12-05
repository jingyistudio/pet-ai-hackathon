/**
 * 用户反馈收件箱的后端行为验收（2026-08-08）
 *
 * 为什么值得单测：lib/feedback.js 的列表查询是**手写 $n 的动态 WHERE**（三个视图 + 时间游标翻页），
 * 这类拼串最容易出「参数错位 / 视图切换失效 / 翻页翻不动」，而且真机上只表现为"看不到某些反馈"——
 * 不会报错，只会静默漏掉用户说的话。
 *
 * 跑法：node scripts/test-feedback.mjs   （pglite，零成本、不连线上库、不部署）
 */
let PGlite;
try { ({ PGlite } = await import('@electric-sql/pglite')); }
catch { console.log('跳过：未安装 @electric-sql/pglite'); process.exit(0); }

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

const F = await import(pathToFileURL(ROOT + '/lib/feedback.js').href);

let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };
const section = (t) => console.log(`\n── ${t} ──`);

// ── 建两个用户：一个有名字（收件箱要显示"这是谁说的"），一个匿名 ──
const u1 = (await db.query(`INSERT INTO users (display_name) VALUES ('豆豆妈') RETURNING id`)).rows[0].id;

section('提交');
const a = await F.createFeedback({ userId: u1, kind: 'bug', text: '点发送没反应', contact: 'wx_doudou', phoneOs: 'ios', fromPage: 'pages/pet/pet', appVersion: 'trial 1.1.4' });
check('登录用户能发', !!a.id);
const b = await F.createFeedback({ userId: null, kind: 'idea', text: '想要多宠切换' });
check('没登录也能发（反馈入口不该被登录态挡住）', !!b.id);
const c = await F.createFeedback({ userId: null, kind: '不认识的类型', text: '随便说说' });
check('类型不认识时归 other，不因为一个标签把整条话丢掉', !!c.id);

let threw = '';
try { await F.createFeedback({ userId: null, text: '   ' }); } catch (e) { threw = e.message; }
check('空内容拒收', !!threw, threw);

section('列表 / 视图');
let list = await F.listFeedback({});
check('默认只看待处理，三条都在', list.items.length === 3, 'got ' + list.items.length);
check('未处理条数对得上', list.newCount === 3, 'got ' + list.newCount);
check('按时间倒序（最新的在最上面）', list.items[0].text === '随便说说', list.items[0].text);
const first = list.items.find((x) => x.text === '点发送没反应');
check('联系方式 / 手机 / 来源页 / 版本都原样带回来',
  first.contact === 'wx_doudou' && first.phoneOs === 'ios' && first.fromPage === 'pages/pet/pet' && first.appVersion === 'trial 1.1.4');
check('显示得出是谁说的', first.nickname === '豆豆妈', first.nickname);
check('类型有中文标签（前端不用再翻译一遍）', first.kindLabel === '遇到问题', first.kindLabel);
const other = list.items.find((x) => x.text === '随便说说');
check('不认识的类型落成 other', other.kind === 'other', other.kind);

section('处理动作');
await F.actFeedback(a.id, 'done');
list = await F.listFeedback({ view: 'open' });
check('处理完的从「待处理」里消失', !list.items.some((x) => x.id === a.id));
check('未处理条数跟着减', list.newCount === 2, 'got ' + list.newCount);
list = await F.listFeedback({ view: 'done' });
check('「已处理」里找得到它', list.items.length === 1 && list.items[0].id === a.id);
list = await F.listFeedback({ view: 'all' });
check('「全部」三条都在', list.items.length === 3, 'got ' + list.items.length);

await F.actFeedback(a.id, 'reopen');
check('能退回待处理', (await F.countNewFeedback()) === 3);

let t2 = '';
try { await F.actFeedback(a.id, 'drop'); } catch (e) { t2 = e.message; }
check('不认识的操作拒绝执行', !!t2, t2);
let t3 = '';
try { await F.actFeedback('00000000-0000-0000-0000-000000000000', 'done'); } catch (e) { t3 = e.message; }
check('改不存在的反馈回 404 而不是静默成功', !!t3, t3);

section('翻页');
// 一次多灌几条，跨过一页 30 条的边界
for (let i = 0; i < 35; i++) await F.createFeedback({ userId: null, text: '批量 ' + i });
const p1 = await F.listFeedback({ view: 'all' });
check('第一页 30 条', p1.items.length === 30, 'got ' + p1.items.length);
check('给了下一页游标', !!p1.nextBefore);
const p2 = await F.listFeedback({ view: 'all', before: p1.nextBefore });
check('第二页拿到剩下的 8 条', p2.items.length === 8, 'got ' + p2.items.length);
const ids = new Set(p1.items.map((x) => x.id));
check('两页之间不重复、不漏', !p2.items.some((x) => ids.has(x.id)));
check('翻到底就没有下一页游标了', !p2.nextBefore);
const bad = await F.listFeedback({ view: 'all', before: '不是时间' });
check('游标是垃圾串时退化成第一页，不炸', bad.items.length === 30, 'got ' + bad.items.length);

console.log(failures ? `\n❌ ${failures} 项没过` : '\n✅ 全过');
process.exit(failures ? 1 : 0);
