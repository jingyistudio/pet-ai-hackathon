#!/usr/bin/env node
/**
 * test-read-lanes-1117.mjs —— lib/read-lanes.js（只读、几条连接同时跑）的出错路径和上限
 *
 * 用假连接池直接测线上那段 readOnlyLanes（不是抄一份）：
 *   正常 4 条 / 晚到的不用并且还回去 / 查询出错全部 ROLLBACK / 第一条拿不到或 BEGIN 失败 / 其余某条 BEGIN 失败 /
 *   ROLLBACK、COMMIT 失败的连接销毁 / 每条同一时刻只跑一句 / 结束后再用 q 被拒 / broadcast 补跑 /
 *   db.js 的上限（默认驱动 4 条、DB_DRIVER=pg 时 PG_POOL_MAX 的一半）。
 * 跑法：node scripts/test-read-lanes-1117.mjs
 */
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { readOnlyLanes } = await import(pathToFileURL(ROOT + '/lib/read-lanes.js').href);

let fails = 0; let passes = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${!cond && extra ? '  ' + extra : ''}`);
  if (cond) passes += 1; else fails += 1;
};
const J = (x) => JSON.stringify(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 假连接池：opts.delay(i) 第 i 条晚多少到；opts.connectFail(i) / beginFail(i) / rollbackFail(i) / commitFail(i)；
//   查询文本 'FAIL' 会报错；'Q:<ms>' 等 ms 后回 { rows: [{ lane: id }] }。
function pool(opts = {}) {
  const st = { connects: 0, releases: [], log: [], overlap: false, inflight: 0, maxInflight: 0 };
  const connect = async () => {
    const id = st.connects; st.connects += 1;
    await sleep(opts.delay ? opts.delay(id) : 0);
    if (opts.connectFail && opts.connectFail(id)) throw new Error('connect fail ' + id);
    let busy = false;
    return {
      id,
      async query(text) {
        if (busy) st.overlap = true;
        busy = true; st.inflight += 1; if (st.inflight > st.maxInflight) st.maxInflight = st.inflight;
        try {
          st.log.push([id, text]);
          await sleep(opts.rt == null ? 5 : opts.rt);
          if (/^BEGIN/.test(text) && opts.beginFail && opts.beginFail(id)) throw new Error('begin fail ' + id);
          if (text === 'ROLLBACK' && opts.rollbackFail && opts.rollbackFail(id)) throw new Error('rollback fail ' + id);
          if (text === 'COMMIT' && opts.commitFail && opts.commitFail(id)) throw new Error('commit fail ' + id);
          if (text === 'FAIL') throw new Error('query fail');
          const m = /^Q:(\d+)$/.exec(text);
          if (m) await sleep(Number(m[1]));
          return { rows: [{ lane: id }] };
        } finally { busy = false; st.inflight -= 1; }
      },
      release(destroy) { st.releases.push([id, destroy === true]); },
    };
  };
  const by = (id, re) => st.log.filter(([i, t]) => i === id && re.test(t)).length;
  return { connect, st, by };
}
async function run(p, n, fn, o = {}) {
  let settled = Promise.resolve();
  let err = null; let out = null;
  try { out = await readOnlyLanes(p.connect, n, fn, { ...o, onSettled: (s) => { settled = s; } }); } catch (e) { err = e; }
  await settled;
  return { out, err };
}

// 1. 正常：4 条都到、同时跑、BEGIN 和 SET 一趟、COMMIT 后台补、都还回去
{
  const p = pool({ rt: 10 });
  let stats = null;
  const r = await run(p, 4, async (q) => {
    const rs = await Promise.all(Array.from({ length: 12 }, () => q('Q:20')));
    stats = q.stats();
    return rs.map((x) => x.rows[0].lane);
  }, { statementTimeoutMs: 8000 });
  const lanesUsed = new Set(r.out);
  check('正常：4 条连接都用上、最多同时 4 句、每条同一时刻只跑一句', lanesUsed.size === 4 && stats.maxInFlight === 4 && !p.st.overlap, J([stats, [...lanesUsed]]));
  check('正常：每条 BEGIN 时就带上 SET LOCAL statement_timeout（一趟），q.statementTimeoutMs=8000', [0, 1, 2, 3].every((i) => p.by(i, /^BEGIN READ ONLY; SET LOCAL statement_timeout = 8000$/) === 1));
  check('正常：每条都 COMMIT、都还回去（不销毁）', [0, 1, 2, 3].every((i) => p.by(i, /^COMMIT$/) === 1) && p.st.releases.length === 4 && p.st.releases.every(([, d]) => !d), J(p.st.releases));
}

// 2. 结果先交、COMMIT 后补：readOnlyLanes 返回时 COMMIT 还没回来
{
  const p = pool({ rt: 30 });
  let returnedAt = 0; let releasedBefore = -1;
  let settled;
  const out = await readOnlyLanes(p.connect, 2, async (q) => (await q('Q:0')).rows.length, { onSettled: (s) => { settled = s; } });
  returnedAt = Date.now(); releasedBefore = p.st.releases.length;
  await settled;
  check('结果先交回去、COMMIT 在后台补完才还连接（省最后一趟来回）', out === 1 && releasedBefore === 0 && p.st.releases.length === 2, J([releasedBefore, p.st.releases.length]));
}

// 3. 晚到的不用：第 2、3 条 200ms 才到，extraWaitMs=50 → 只用 1–2 条；晚到的到了就还
{
  const p = pool({ delay: (i) => (i === 0 ? 0 : i === 1 ? 10 : 200), rt: 5 });
  let stats = null;
  const r = await run(p, 4, async (q) => { await Promise.all(Array.from({ length: 6 }, () => q('Q:5'))); stats = q.stats(); return true; }, { extraWaitMs: 50 });
  await sleep(250);
  check('连接池忙：等不到的那几条不等（这里只用了 ≤2 条），活照样干完', r.out === true && stats.lanes <= 2, J(stats));
  check('晚到的连接到了就直接还回去，一条不漏', p.st.releases.length === p.st.connects, J([p.st.releases.length, p.st.connects]));
}

// 4. 查询出错：全部 ROLLBACK、都还回去、没发出去的不发、错抛出去、没有 COMMIT
{
  const p = pool({ rt: 5 });
  const r = await run(p, 3, async (q) => { await Promise.all([q('Q:30'), q('FAIL'), q('Q:30'), q('Q:30'), q('Q:30'), q('Q:30')]); });
  const commits = p.st.log.filter(([, t]) => t === 'COMMIT').length;
  const rollbacks = p.st.log.filter(([, t]) => t === 'ROLLBACK').length;
  check('查询出错：错抛出去；每条 ROLLBACK、没有 COMMIT；都还回去', r.err && /query fail/.test(r.err.message) && commits === 0 && rollbacks === 3 && p.st.releases.length === 3, J([r.err && r.err.message, commits, rollbacks, p.st.releases]));
}

// 5. 第一条拿不到：整次失败；其余到了的还回去
{
  const p = pool({ connectFail: (i) => i === 0, delay: (i) => (i === 0 ? 20 : 0) });
  const r = await run(p, 3, async () => true);
  await sleep(50);
  check('第一条连接拿不到：整次失败，其余两条拿到的都还回去', r.err && /connect fail 0/.test(r.err.message) && p.st.releases.length === 2, J([r.err && r.err.message, p.st.releases]));
}

// 6. 第一条 BEGIN 失败：整次失败，第一条销毁；其余 BEGIN 了的 ROLLBACK 再还
{
  const p = pool({ beginFail: (i) => i === 0, rt: 5 });
  const r = await run(p, 3, async () => true);
  await sleep(50);
  const destroyed0 = p.st.releases.find(([i]) => i === 0);
  const others = p.st.releases.filter(([i]) => i !== 0);
  check('第一条 BEGIN 失败：整次失败、第一条销毁；其余的先 ROLLBACK 再还（不把开着事务的连接还回池里）', r.err && destroyed0 && destroyed0[1] === true && others.length === 2 && [1, 2].every((i) => p.by(i, /^ROLLBACK$/) === 1), J([p.st.releases, p.st.log]));
}

// 6b. 其余几条比第一条先到、已经 BEGIN 加进来了，第一条才 BEGIN 失败：先到的也要 ROLLBACK 再还（不能漏）
{
  const p = pool({ beginFail: (i) => i === 0, delay: (i) => (i === 0 ? 40 : 0), rt: 5 });
  const r = await run(p, 3, async () => true);
  await sleep(50);
  check('其余几条先到、第一条后到又 BEGIN 失败：先到的两条 ROLLBACK 后还回去，三条一条不漏', r.err && p.st.releases.length === 3 && [1, 2].every((i) => p.by(i, /^ROLLBACK$/) === 1), J([p.st.releases, p.st.log]));
}

// 7. 其余某条 BEGIN 失败：那条销毁，活在其余连接上照样干完
{
  const p = pool({ beginFail: (i) => i === 2, rt: 5 });
  let stats = null;
  const r = await run(p, 3, async (q) => { await Promise.all(Array.from({ length: 6 }, () => q('Q:5'))); stats = q.stats(); return 'ok'; });
  const bad = p.st.releases.find(([i]) => i === 2);
  check('其余某条 BEGIN 失败：那条销毁不用，活在另外两条上干完', r.out === 'ok' && stats.lanes === 2 && bad && bad[1] === true && p.st.releases.length === 3, J([stats, p.st.releases]));
}

// 8. ROLLBACK 失败 / COMMIT 失败的连接：还的时候销毁（不带坏状态回池里）；COMMIT 失败不影响结果
{
  const p = pool({ rollbackFail: (i) => i === 1, rt: 5 });
  await run(p, 2, async (q) => { await Promise.all([q('Q:5'), q('FAIL')]); });
  const d1 = p.st.releases.find(([i]) => i === 1);
  check('ROLLBACK 失败的那条：还的时候销毁', d1 && d1[1] === true, J(p.st.releases));
  const p2 = pool({ commitFail: (i) => i === 0, rt: 5 });
  const r2 = await run(p2, 2, async (q) => (await q('Q:1')).rows.length);
  const d0 = p2.st.releases.find(([i]) => i === 0);
  check('COMMIT 失败的那条：结果照给、那条销毁', r2.out === 1 && d0 && d0[1] === true, J(p2.st.releases));
}

// 9. 结束以后再用 q：直接拒（不会在已经交还的连接上跑）
{
  const p = pool({ rt: 5 });
  let keep = null;
  await run(p, 2, async (q) => { keep = q; return true; });
  let rejected = false;
  try { await keep('Q:1'); } catch (e) { rejected = true; }
  check('结束以后再用 q：直接拒', rejected);
}

// 10. broadcast：现有每条一次；后加进来的那条开工前补跑一次
{
  const p = pool({ delay: (i) => (i === 0 ? 0 : 40), rt: 5 });
  let stats = null;
  await run(p, 3, async (q) => {
    await q.broadcast('SET LOCAL statement_timeout = 8000');
    await Promise.all(Array.from({ length: 9 }, () => q('Q:15')));
    stats = q.stats();
  });
  const sets = [0, 1, 2].map((i) => p.by(i, /^SET LOCAL/));
  const firstWorkAfterSet = [1, 2].every((i) => {
    const mine = p.st.log.filter(([id]) => id === i).map(([, t]) => t);
    return mine[0].startsWith('BEGIN') && mine[1].startsWith('SET LOCAL');
  });
  check('broadcast：先到的那条设一次，晚到的两条开工前各补设一次（每条恰好一次、排在活儿前面）', stats.lanes === 3 && sets.every((n) => n === 1) && firstWorkAfterSet, J([stats, sets, p.st.log.slice(0, 12)]));
}

// 11. db.js 的上限
{
  const dbUrl = pathToFileURL(ROOT + '/lib/db.js').href;
  const probe = (env) => execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${J(dbUrl)}); console.log(m.READ_LANES_MAX)`],
    { env: { ...process.env, DATABASE_URL: '', POSTGRES_URL: '', ...env }, encoding: 'utf8' }).trim();
  const def = probe({ DB_DRIVER: '' });
  const pg5 = probe({ DB_DRIVER: 'pg', PG_POOL_MAX: '5' });
  const pg20 = probe({ DB_DRIVER: 'pg', PG_POOL_MAX: '20' });
  const pg1 = probe({ DB_DRIVER: 'pg', PG_POOL_MAX: '1' });
  check('上限：默认驱动（池子 10 条、和用户共用）最多 4 条；pg 驱动＝池子的一半（5→2、20→4 封顶、1→1）', def === '4' && pg5 === '2' && pg20 === '4' && pg1 === '1', J({ def, pg5, pg20, pg1 }));
}

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}（通过 ${passes} 项）`);
process.exit(fails ? 1 : 0);
