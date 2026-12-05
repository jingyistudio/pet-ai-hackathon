// lib/read-lanes.js —— 只读、几条连接同时跑（2026-11-17 · /api/admin/insights overview 提速）
//
// 本文件不 import 任何东西：lib/db.js 把真连接（Neon ws / pg Pool）递进来用；测试塞假连接池进来，测的就是线上跑的这一段。
//
// readOnlyLanes(connect, n, fn, { extraWaitMs, statementTimeoutMs, onSettled })：
//   · n 条连接同时去拿（库在境外，新连一条要好几趟来回，排着拿就白等）。第一条到手、BEGIN 完就开工，后面几条到一条加一条，不等齐。
//     第一条照常等；其余几条拿连接最多等 extraWaitMs（默认 3 秒）——连接池忙就少拿几条、不和用户请求抢，晚到的直接还回去。
//   · 每条各自 BEGIN READ ONLY：写一样被库拒。给了 statementTimeoutMs 就和 SET LOCAL statement_timeout 拼成一趟发
//     （q.statementTimeoutMs 告诉调用方「每条都已经设好了」）。第一条 BEGIN 失败＝整次失败；其余失败的那条丢掉（销毁）。
//   · fn(q)：q(text, params) 把查询派给空着的那条连接；互不依赖的查询用 Promise.all 一起发，就几条同时跑。
//     q.broadcast(text) 现有每条各跑一次，后加进来的那条开工前也先补跑一次；q.stats() 几条 / 几句 / 最多同时几句 / 第一条到手用了多久。
//   · 成功：手上的查询都回来就把结果交回去；COMMIT 在后台补（只读事务，结果已经读完了），COMMIT 完才还回池里——省掉最后一趟来回。
//     onSettled(promise)：拿到「所有连接都还回去了」那一刻（测试用）。
//   · 失败：没发出去的不发了 → 每条 ROLLBACK → 还（ROLLBACK 都失败的销毁），再把错抛出去。
//   · 几条连接各自一个快照，前后差几十毫秒；统计数据可以接受（同一条连接内的几句仍是同一个事务）。
export async function readOnlyLanes(connect, n, fn, { extraWaitMs = 3000, statementTimeoutMs = null, onSettled = null } = {}) {
  const want = Math.max(1, Math.floor(Number(n) || 1));
  const t0 = Date.now();
  const ms = statementTimeoutMs == null ? null : Math.max(1000, Math.min(60000, Math.floor(Number(statementTimeoutMs))));
  const beginSql = ms == null ? 'BEGIN READ ONLY' : `BEGIN READ ONLY; SET LOCAL statement_timeout = ${ms}`;

  const lanes = [];
  const queue = [];
  const replay = []; // broadcast 过的句子：后加进来的连接开工前先补跑
  let inflight = 0; let maxInflight = 0; let queries = 0; let maxLanes = 0;
  let failed = null; let finished = false;
  const done = () => finished || failed;
  const safeRelease = (c, destroy) => { try { c.release(destroy ? true : undefined); } catch (_) { /* 已经还回去了 */ } };

  function pump() {
    for (const lane of lanes) {
      if (lane.busy) continue;
      const idx = queue.findIndex((j) => j.pin === undefined || j.pin === lane);
      if (idx < 0) continue;
      const job = queue.splice(idx, 1)[0];
      lane.busy = true; inflight += 1; queries += 1; if (inflight > maxInflight) maxInflight = inflight;
      Promise.resolve().then(() => lane.c.query(job.text, job.params)).then(job.resolve, job.reject).finally(() => {
        lane.busy = false; inflight -= 1; pump();
      });
    }
  }
  function addLane(c) {
    const lane = { c, busy: false, bad: false };
    // 补跑 broadcast 过的句子（排在这条连接所有活儿的最前面）；补跑失败＝这条连接不用了
    const init = replay.map((r) => ({ text: r.text, params: r.params, pin: lane, resolve() {}, reject() { lane.bad = true; dropLane(lane); } }));
    queue.unshift(...init);
    lanes.push(lane);
    if (lanes.length > maxLanes) maxLanes = lanes.length;
    pump();
  }
  function dropLane(lane) {
    const i = lanes.indexOf(lane);
    if (i < 0) return;
    lanes.splice(i, 1);
    for (let k = queue.length - 1; k >= 0; k -= 1) {
      if (queue[k].pin === lane) { const j = queue.splice(k, 1)[0]; j.reject(new Error('这条连接补设置失败，已经不用了')); }
    }
    Promise.resolve().then(() => lane.c.query('ROLLBACK')).catch(() => {}).then(() => safeRelease(lane.c, true));
  }
  const submit = (text, params, pin) => new Promise((resolve, reject) => {
    if (failed) { reject(failed); return; }
    if (finished) { reject(new Error('这一段只读已经结束了')); return; }
    queue.push({ text, params: params || [], pin, resolve, reject });
    pump();
  });

  // 其余几条：同时去拿，到一条 BEGIN 一条、加一条
  const joins = Array.from({ length: want - 1 }, () => new Promise((resolveJoin) => {
    let gaveUp = false;
    const timer = setTimeout(() => { gaveUp = true; resolveJoin(); }, extraWaitMs);
    Promise.resolve().then(connect).then(async (c) => {
      if (gaveUp || done()) { clearTimeout(timer); safeRelease(c); resolveJoin(); return; }
      clearTimeout(timer);
      try { await c.query(beginSql); } catch (e) { safeRelease(c, true); resolveJoin(); return; }
      if (done()) { try { await c.query('ROLLBACK'); safeRelease(c); } catch (_) { safeRelease(c, true); } resolveJoin(); return; }
      addLane(c);
      resolveJoin();
    }, () => { clearTimeout(timer); resolveJoin(); });
  }));

  // 第一条：照常等；拿不到或 BEGIN 失败＝整次失败。
  //   其余几条可能比第一条先到、已经 BEGIN 加进来了：这些先 ROLLBACK 再还；还没到的到了会看 failed 自己还。
  const abortEarly = async (e) => {
    failed = e;
    const early = lanes.splice(0);
    await Promise.all(early.map((l) => Promise.resolve().then(() => l.c.query('ROLLBACK')).then(() => safeRelease(l.c), () => safeRelease(l.c, true))));
    if (typeof onSettled === 'function') onSettled(Promise.all(joins).then(() => {}));
  };
  let first;
  try {
    first = await connect();
  } catch (e) {
    await abortEarly(e);
    throw e;
  }
  try {
    await first.query(beginSql);
  } catch (e) {
    safeRelease(first, true);
    await abortEarly(e);
    throw e;
  }
  const acquireMs = Date.now() - t0;
  addLane(first);

  const q = (text, params) => submit(text, params);
  q.broadcast = (text, params) => {
    replay.push({ text, params: params || [] });
    return Promise.all(lanes.map((l) => submit(text, params, l)));
  };
  q.statementTimeoutMs = ms;
  Object.defineProperty(q, 'lanes', { get: () => lanes.length });
  q.stats = () => ({ lanes: maxLanes, wanted: want, acquireMs, queries, maxInFlight: maxInflight });
  const drained = () => new Promise((resolve) => {
    const tick = () => (inflight === 0 && queue.length === 0 ? resolve() : setTimeout(tick, 5));
    tick();
  });
  const releaseAll = () => { for (const l of lanes) safeRelease(l.c, l.bad); };

  let out;
  try {
    out = await fn(q);
    await drained();
  } catch (e) {
    failed = e;
    for (const j of queue.splice(0)) j.reject(e); // 还没发出去的不发了
    await drained();
    await Promise.all(lanes.map((l) => Promise.resolve().then(() => l.c.query('ROLLBACK')).catch(() => { l.bad = true; /* 连接已经断了：还的时候销毁 */ })));
    releaseAll();
    if (typeof onSettled === 'function') onSettled(Promise.all(joins).then(() => {}));
    throw e;
  }
  finished = true;
  const settle = Promise.all(lanes.map((l) => Promise.resolve().then(() => l.c.query('COMMIT')).catch(() => { l.bad = true; })))
    .then(releaseAll)
    .then(() => Promise.all(joins))
    .then(() => {});
  if (typeof onSettled === 'function') onSettled(settle);
  return out;
}

export default { readOnlyLanes };
