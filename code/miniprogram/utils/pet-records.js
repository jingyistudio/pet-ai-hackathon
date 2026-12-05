// 宠物记录的唯一本地写入通道（2026-07-29 从 pages/petdata 抽出，只搬不改）。
//   起因：主页工作台要做「今天 +1」这种就地快记，如果自己另写一套 setPetData，
//   会绕开 petdata 页原有的三道保护——
//     ① _mutSeq 计数：慢返回的 getMe() 旧快照不许顶掉刚记的数据
//     ② dirty 标记：本地有未同步改动时，服务端快照整个丢弃，本地优先
//     ③ 推送成功后按 JSON 签名比对才清 dirty：推送途中又有新改动，不会被误标"已同步"
//   两个页面必须共用同一份，否则「首页 +1 → 立刻进档案页 → 慢响应把刚记的顶掉」这条路径
//   防不住(2026-07-29 规划时定位到的坑，档案页自己一直没出过事只是因为只有它一个写入方)。
//
// 🔴 2026-09-19 重写写入规矩（M-DATA-OVERWRITE / M-LOST-SYNC，P0 数据安全）：
//   以前 mutate 直接拿本机那份改完、把 health/expenses/walks/daily/lost 【整份】推上去，
//   后端 profile 是按第一层键整块替换——换过手机 / 重装 / 退出登录 / 清过缓存的人（本机是空的或旧的），
//   在首页顺手记一笔体重，服务器上的疫苗、驱虫、用药、账本、走丢电话就全被清空，扫牌拨号被悄悄重新打开；
//   在主页点过「TA 回来了」再记一笔，走丢求助又被推回开着。正式版 1.2.2 就有。现在四条规矩：
//   ① 本机资料在【这次打开小程序】里没和服务器对过（isFresh 为假），就绝不往外推。
//      先拉一次服务器那份，把本机这几笔合进去（按条目 id 合并，本机新增的保留、本机删掉的不复活），再推；
//      拉不到就只存在手机上、标着未同步，提示「刚才没连上，记在手机上了，连上后会自动补上」。
//      「对过」要同时满足：本次打开时 seedFromServer 跑过 + 本机存的 hydratedAt 还是那一次的
//      ——退出登录 / 清缓存把本机那份删了，hydratedAt 跟着没了，就自动变回「没对过」。
//   ② 只推这次真改了的那几块（touched 记着改过哪几块），没动的块不带，别处写的就不会被这台手机顶掉。
//   ③ lost（走丢求助 / 扫牌拨号）永远不跟日常记录走，只由 saveLost 单独写、等服务器回执。
//   ④ 服务器那份灌进本机的合并规则只有 seedFromServer 这一份（资料页 / 宠物房 / AI 助手共用），
//      lost 一律以服务器为准。
//
// 用法（页面侧，例子见 pages/petdata/petdata.js）：
//   const petRecords = require('../../utils/pet-records');
//   const fresh = petRecords.mutate(petId, (d) => { d.health.weights.unshift(rec); });
//   if (fresh) { this._data = fresh; this.render(); }  // 要不要立刻重渲染，页面自己决定
const store = require('./store');
const api = require('./api');

// 每只宠物一个改动计数，按 petId 存（不挂在某个 Page 实例上）——多页面共用同一份才挡得住
// "旧响应顶掉新数据"这条竞态；单页面场景下和原来"挂在 this._mutSeq 上"完全等价。
const _seq = {};
// petId → 本次打开小程序时和服务器对过的那一刻（= 当时写进本机的 hydratedAt）。见抬头规矩 ①。
const _fresh = {};
// petId → 最近一次从服务器拿到的 lost（本次打开期间）。走丢相关的写入都以它为底拼。
const _serverLost = {};
// petId → 上面那份是什么时候拿到的；petId → 存过几次走丢（refreshLost 用它判断「问的这会儿刚存过」）。
//   2026-09-19 复核补：小程序在后台能挂很久，这台手机上缓存的那份可能是一小时前的——
//   同一个号在另一台手机上刚关了扫牌拨号，这边拿旧底子开走丢，会把它翻回开着。超过 LOST_BASE_TTL 就先重新问一次。
const _serverLostAt = {};
const _lostSeq = {};
const LOST_BASE_TTL = 120000;
function _setServerLost(petId, lost) { _serverLost[petId] = lost; _serverLostAt[petId] = Date.now(); }
// petId → 正在补拉服务器的那个 Promise，防几处同时拉。
const _hydrating = {};

const OFFLINE_TIP = '刚才没连上，记在手机上了，连上后会自动补上';
// 同一阵子连记好几笔都没推上去：只说一次（10 秒内不重复弹）
let _lastTipAt = 0;
// petId → 这只是「家人」身份在看（服务器给的那份带 role:'family'）。家人只能按条写，整份 PATCH 是主人的（排 bug 5-12）。
const _famPets = {};
const DENIED_TIP = '这一笔没记上，回 TA 的主页刷新看看';
function _tipOffline() {
  if (Date.now() - _lastTipAt < 10000) return;
  _lastTipAt = Date.now();
  try { wx.showToast({ title: OFFLINE_TIP, icon: 'none', duration: 2600 }); } catch (e) {}
}

function bumpSeq(petId) {
  if (!petId) return 0;
  _seq[petId] = (_seq[petId] || 0) + 1;
  return _seq[petId];
}
function currentSeq(petId) {
  return (petId && _seq[petId]) || 0;
}
// 发请求前把所有宠物的计数拍一张照：宠物房发 /api/me 时还不知道回来的是哪一只。
function seqSnapshot() { return Object.assign({}, _seq); }

function isFresh(petId) {
  if (!petId || !_fresh[petId]) return false;
  return store.getPetData(petId).hydratedAt === _fresh[petId];
}

const J = (v) => JSON.stringify(v === undefined ? null : v);
const hasOwn = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));

function _normLost(l) {
  l = (l && typeof l === 'object' && !Array.isArray(l)) ? l : {};
  return { on: !!l.on, phone: l.phone || '', wechat: l.wechat || '', note: l.note || '', until: l.until || '', tagCall: l.tagCall !== false };
}

// 健康记录里「一条一条」的那几类，和只有一格字的那几项（对着后端 lib/pet-profile.js HEALTH_LIST_KINDS / HEALTH_TEXT_FIELDS）
const HEALTH_LIST = ['vaccines', 'deworming', 'cares', 'symptoms', 'poops', 'medications', 'weights'];
const HEALTH_TEXT = ['allergies', 'history', 'vetName', 'vetPhone', 'sterilized'];
const HEALTH_OPS_MAX = 60; // 后端一次最多收这么多下（lib/pet-health-ops.js MAX_OPS）
// 这一类里新增 / 改过的是哪几条（按 id）
function _collectUp(b, a, up) {
  if (!Array.isArray(a)) return;
  const prev = {};
  (Array.isArray(b) ? b : []).forEach((r) => { if (r && r.id) prev[r.id] = J(r); });
  a.forEach((r) => { if (r && r.id && prev[r.id] !== J(r) && up.indexOf(r.id) < 0) up.push(r.id); });
}

// 这一笔改了哪几块 / 删了哪几条（按 id）。touched 的键：'health.<类>'、'expenses'、'walks'、'daily'、'basic.<字段>'。
function _collectDel(b, a, delIds) {
  if (!Array.isArray(b)) return;
  const now = {};
  (Array.isArray(a) ? a : []).forEach((r) => { if (r && r.id) now[r.id] = 1; });
  b.forEach((r) => { if (r && r.id && !now[r.id] && delIds.indexOf(r.id) < 0) delIds.push(r.id); });
}
function _diff(before, after, touched, delIds, upIds, delHealth) {
  const hb = before.health || {};
  const ha = after.health || {};
  Object.keys(hb).concat(Object.keys(ha)).forEach((k) => {
    if (J(hb[k]) !== J(ha[k])) {
      touched['health.' + k] = 1; _collectDel(hb[k], ha[k], delIds);
      // 按条写要知道「改了哪几条、删了哪几条」（2026-09-30 · 2a）
      if (upIds && HEALTH_LIST.indexOf(k) >= 0) { upIds[k] = (upIds[k] || []).slice(); _collectUp(hb[k], ha[k], upIds[k]); _collectDel(hb[k], ha[k], delHealth); }
    }
  });
  ['expenses', 'walks'].forEach((k) => {
    if (J(before[k]) !== J(after[k])) { touched[k] = 1; _collectDel(before[k], after[k], delIds); }
  });
  if (J(before.daily) !== J(after.daily)) touched.daily = 1;
  // 档案字段只记这三个平铺的（AI 助手问绝育就是这条路）；整组档案走 basicDirty（资料页编辑器），见 _payloadOf。
  const bb = before.basic || {};
  const ba = after.basic || {};
  ['birthday', 'sex', 'sterilized'].forEach((k) => { if (J(bb[k]) !== J(ba[k])) touched['basic.' + k] = 1; });
}
// 老版本留下的「dirty 但不知道改了哪块」：有内容的块都当改过——下面按条目合并，不会删服务器上的东西。
//   怎么认「老版本留下的」：dirty 了却一块改动都没记，而且不是「新版本对过服务器之后只改了整组档案（basicDirty）」。
//   2026-09-19 复核补：原来只要 basicDirty 就不认——1.2.2 上档案编辑器存过没推上去、又离线记了一针疫苗的，
//   升级后第一次合并会把这针丢掉（basicDirty 在老版本里同样会留着）。老版本从不写 hydratedAt，拿它来分。
function _isLegacyDirty(d) {
  return !!d.dirty && !Object.keys(d.touched || {}).length && !(d.basicDirty && d.hydratedAt);
}
function _legacyTouched(d) {
  const t = {};
  const h = d.health || {};
  Object.keys(h).forEach((k) => { const v = h[k]; if (Array.isArray(v) ? v.length : v) t['health.' + k] = 1; });
  if ((d.expenses || []).length) t.expenses = 1;
  if ((d.walks || []).length) t.walks = 1;
  return t;
}

// 服务器那份 + 本机这份 → 按条目合并。本机新增的留着（排前面，和 unshift 的习惯一致）、
//   同一个 id 以本机为准（本机刚改过它）、本机删掉的（delIds）不复活、服务器上别处新记的照样留着。
//   服务器上没有 id 的老记录：本机有一条内容完全一样的（只是被 ensureIds 补了 id）就当同一条，别变成两条。
//   体重另按日期去重：本机新记的那天，服务器上【本机没有】的同一天那条被换掉（首页「同一天再称一次＝改写今天那条」）。
function _union(serverList, localList, delSet, byDate) {
  const srv = Array.isArray(serverList) ? serverList : [];
  const loc = Array.isArray(localList) ? localList : [];
  const locById = {};
  loc.forEach((r) => { if (r && r.id) locById[r.id] = r; });
  const srvIds = {};
  const srvNoId = {};
  srv.forEach((r, i) => {
    if (!r) return;
    if (r.id) srvIds[r.id] = 1;
    else srvNoId[J(r)] = i;
  });
  const replaced = {};
  const localOnly = [];
  loc.forEach((r) => {
    if (!r) return;
    if (r.id && srvIds[r.id]) return;
    if (r.id && delSet[r.id]) return;
    const bare = Object.assign({}, r); delete bare.id;
    if (hasOwn(srvNoId, J(bare))) { replaced[srvNoId[J(bare)]] = r; return; }
    localOnly.push(r);
  });
  const localDates = {};
  if (byDate) localOnly.forEach((r) => { if (r.date) localDates[r.date] = 1; });
  const out = localOnly.slice();
  srv.forEach((r, i) => {
    if (!r) return;
    if (r.id && delSet[r.id]) return;
    if (replaced[i]) { out.push(replaced[i]); return; }
    if (r.id && locById[r.id]) { out.push(locById[r.id]); return; }
    if (byDate && r.date && localDates[r.date]) return;
    out.push(r);
  });
  return out;
}

// ── 服务器那份灌进本机：唯一的合并规则（资料页 applyServerPet / 宠物房 loadPet / AI 助手共用）──
//   reqSeq = 发起那次 /api/me 时的改动计数（可省）。本机已经对过、而请求期间又记过东西 → 这份快照可能比
//   刚推上去的旧，整份丢掉（return null）；本机还没对过时不会有任何推送发生过，改过的块都在 touched 里，合并是安全的。
//   返回合并后的本机数据；有没推上去的改动时顺手推一次（只推改过的块）。
function seedFromServer(petId, pet, reqSeq) {
  if (!petId || !pet) return null;
  if (reqSeq !== undefined && isFresh(petId) && currentSeq(petId) !== reqSeq) return null;
  // 没带 reqSeq（AI 助手 onLoad 那次）又已经对过：分不清这份是不是比刚推上去的旧，就不拿它盖本机，照旧用本机那份。
  if (reqSeq === undefined && isFresh(petId)) return store.getPetData(petId);
  if (pet.role === 'family') _famPets[petId] = true;
  const profile = (pet.profile && typeof pet.profile === 'object' && !Array.isArray(pet.profile)) ? pet.profile : {};
  const local = store.getPetData(petId);
  let touched = Object.assign({}, local.touched || {});
  if (_isLegacyDirty(local)) touched = _legacyTouched(local);
  const delSet = {};
  (local.delIds || []).forEach((id) => { delSet[id] = 1; });
  const srvHealth = (hasOwn(profile, 'health') && profile.health && typeof profile.health === 'object') ? profile.health : null;

  // health 逐键合并、不整块换（2026-08-09）：服务器没带的记录类型保留本地那一份，
  //   否则后端还不认识的新类型(踩过 cares/symptoms)会被静默抹掉，见 store.mergeServerHealth。
  const health = srvHealth ? store.mergeServerHealth(local.health, srvHealth) : Object.assign({}, local.health);
  Object.keys(touched).forEach((tk) => {
    if (tk.indexOf('health.') !== 0) return;
    const k = tk.slice(7);
    const lv = (local.health || {})[k];
    health[k] = Array.isArray(lv) ? _union(srvHealth ? srvHealth[k] : [], lv, delSet, k === 'weights') : lv;
  });
  // 体重的单位：后端 cleanWeight 目前不留 unit（仓鼠 / 鸟按克记的，回来就没了、会被读成公斤）。
  //   同一条（按 id）本机记得单位就补回去，不猜——本机没有的只能等后端把 unit 加进白名单。
  const locUnit = {};
  ((local.health || {}).weights || []).forEach((r) => { if (r && r.id && r.unit) locUnit[r.id] = r.unit; });
  if (Array.isArray(health.weights)) {
    health.weights = health.weights.map((r) => ((r && r.id && !r.unit && locUnit[r.id]) ? Object.assign({}, r, { unit: locUnit[r.id] }) : r));
  }
  const pick = (k) => (touched[k]
    ? _union(profile[k], local[k], delSet, false)
    : (hasOwn(profile, k) ? profile[k] : local[k]));
  const b = local.basic || {};
  const basic = local.basicDirty ? b : {
    birthday: profile.birthday != null ? profile.birthday : b.birthday || '',
    sex: profile.sex != null ? profile.sex : b.sex || '',
    sterilized: profile.sterilized != null ? profile.sterilized : b.sterilized || '',
    breed: (pet.breed != null && pet.breed !== '') ? pet.breed : b.breed || '',
    species: (pet.species != null && pet.species !== '') ? pet.species : b.species || '',
    color: pet.color != null ? pet.color : b.color || '',
    chipId: profile.chipId != null ? profile.chipId : b.chipId || '',
  };
  if (!local.basicDirty) Object.keys(touched).forEach((tk) => { if (tk.indexOf('basic.') === 0) basic[tk.slice(6)] = b[tk.slice(6)]; });
  // 走丢一律以服务器为准（服务器从没存过 = 没开走丢、扫牌拨号按默认开）：朋友看到的就是服务器那份。
  const lost = _normLost(hasOwn(profile, 'lost') ? profile.lost : null);
  const stamp = Date.now();
  store.setPetData(petId, {
    health,
    expenses: pick('expenses'),
    walks: pick('walks'),
    daily: touched.daily ? local.daily : ((hasOwn(profile, 'daily') && profile.daily) ? profile.daily : local.daily),
    lost,
    basic,
    touched,
    delIds: local.delIds || [],
    upIds: local.upIds || {},
    delHealth: local.delHealth || [],
    // 服务器那份里还有没编号的老记录的那几类（按条写认不出它们）：这几类下一次先整份写，写完就都有编号了
    noIdKinds: srvHealth ? HEALTH_LIST.filter((k) => Array.isArray(srvHealth[k]) && srvHealth[k].some((r) => r && !r.id)) : [],
    basicDirty: !!local.basicDirty,
    dirty: Object.keys(touched).length > 0 || !!local.basicDirty,
    hydratedAt: stamp,
  });
  _fresh[petId] = stamp;
  _setServerLost(petId, lost);
  const merged = store.getPetData(petId);
  if (merged.dirty) pushToServer(petId, merged);
  return merged;
}

function _findPet(me, petId) {
  const pets = (me && Array.isArray(me.pets)) ? me.pets : [];
  let pet = pets.filter((p) => p && p.id === petId)[0] || null;
  if (!pet && me && me.pet && me.pet.id === petId) pet = me.pet;
  return pet;
}

// 保证本机已经和服务器对过：对过 → 立刻 true；没对过 → 拉一次 /api/me 灌进来。拉不到 → false。
function ensureFresh(petId) {
  if (!petId) return Promise.resolve(false);
  if (isFresh(petId)) return Promise.resolve(true);
  if (_hydrating[petId]) return _hydrating[petId];
  const p = api.getMe()
    .then((me) => {
      if (isFresh(petId)) return true; // 等的时候别的页面已经灌过了
      const pet = _findPet(me, petId);
      if (!pet) return false;
      seedFromServer(petId, pet);
      return true;
    })
    .catch(() => false)
    .then((ok) => { delete _hydrating[petId]; return ok; });
  _hydrating[petId] = p;
  return p;
}

// 就地改这只宠物的本地数据 → 记下改了哪几块 → 落库 → 推服务器。fn(d) 直接改 d，不用返回值。
// 返回落库后的最新数据；petId 为空时不做任何事、返回 null（调用方据此判断要不要重渲染）。
//   本机永远先存上（资料页「没网也能填、能存」不能坏）；往外推之前必须先和服务器对过（抬头规矩 ①）。
function mutate(petId, fn) {
  if (!petId) return null;
  bumpSeq(petId);
  const d = store.getPetData(petId);
  const before = clone(d);
  fn(d);
  // 走丢 / 扫牌拨号不跟日常记录走（抬头规矩 ③）：谁在这里改了 lost 都不算数，只能走 saveLost。
  d.lost = before.lost;
  let touched = Object.assign({}, before.touched || {});
  if (_isLegacyDirty(before)) touched = _legacyTouched(before);
  const delIds = (before.delIds || []).slice();
  // 老版本留下的改动（不知道改了哪几条）不给 upIds：pushToServer 看到这一类没有 upIds 就退回整份写，不会漏推
  const upIds = _isLegacyDirty(before) ? {} : Object.assign({}, before.upIds || {});
  const delHealth = (before.delHealth || []).slice();
  _diff(before, d, touched, delIds, upIds, delHealth);
  d.touched = touched;
  d.delIds = delIds.slice(-200);
  d.upIds = upIds;
  d.delHealth = delHealth.slice(-200);
  d.noIdKinds = before.noIdKinds || [];
  d.dirty = Object.keys(touched).length > 0 || !!d.basicDirty;
  store.setPetData(petId, d);
  const fresh = store.getPetData(petId);
  // 🔁 排 bug 4-20（2026-10-13）：推没推上去要说一句——以前对过服务器的这条路推失败一个字都不说，
  if (isFresh(petId)) pushToServer(petId, fresh).then((ok) => { if (!ok) _tipOffline(); });
  else {
    // seedFromServer 灌完会自己把这几笔合进去推上去；拉不到就留在手机上（dirty），下次进宠物房 / 资料页再补。
    ensureFresh(petId).then((ok) => {
      if (!ok) _tipOffline();
    });
  }
  return fresh;
}

function mutateHealth(petId, fn) {
  return mutate(petId, (d) => { d.health = d.health || {}; fn(d.health); });
}

// 这一份要推哪几块：只推改过的（touched），lost 永远不带。null = 没什么要推的。
//   档案字段(生日/性别/绝育/芯片号/品种/物种/毛色)【只在 basicDirty=档案编辑器真实保存过 时整组携带】——
//   品种有第二写入方(主页抽屉/AI 助手)，若每次快记都全量回推本地镜像，会把别处刚改的值静默回滚(审查 blocker)。
//   整组携带时：chipId 发原值(空串=显式清空,新后端落空)；birthday/sex/sterilized/breed/species 沿用非空才发
//   (COALESCE 空串不清=已知限制)；color 走三态协议(后端 body.color===undefined 才不动，其余情况按值覆盖含清空)，
//   所以 color 必须无条件带上，不能像 breed 那样"非空才发"，否则清空毛色这个动作发不出去。
//   不整组时：AI 助手这类只改一个字段的（basic.sterilized），只带改过、且非空的那几个平铺字段。
function _payloadOf(d, opt) {
  const t = d.touched || {};
  const b = d.basic || {};
  const prof = {};
  const payload = { profile: prof };
  // 健康记录按条写过了（或这次按条写失败了、留着下次）就不再整份带（2026-09-30 · 2a）
  const withHealth = !(opt && opt.noHealth);
  if (withHealth && Object.keys(t).some((k) => k.indexOf('health.') === 0)) prof.health = d.health;
  if (t.expenses) prof.expenses = d.expenses;
  if (t.walks) prof.walks = d.walks;
  if (t.daily) prof.daily = d.daily;
  if (d.basicDirty) {
    if (b.birthday) prof.birthday = b.birthday;
    if (b.sex) prof.sex = b.sex;
    if (b.sterilized) prof.sterilized = b.sterilized;
    prof.chipId = b.chipId || ''; // 显式发空=允许删除芯片号(错号不复活)
    if (b.breed) payload.breed = b.breed; // pets 顶层列，PATCH 端 COALESCE 非空才覆盖
    if (b.species) payload.species = b.species; // 同 breed，COALESCE 非空才覆盖("主页不能没物种"保护)
    payload.color = b.color || ''; // 三态：无条件带上，允许显式清空
  } else {
    ['birthday', 'sex', 'sterilized'].forEach((k) => { if (t['basic.' + k] && b[k]) prof[k] = b[k]; });
  }
  if (!Object.keys(prof).length && payload.breed === undefined && payload.species === undefined && payload.color === undefined) return null;
  //   后台兜底（L8 lib/profile-guard.js，等部署）按老版本「一个动作只改一处」猜：一次少两条、或少一条又在别处多一条，
  //   就当是空 / 旧本机、把少的补回去——离线删了两针疫苗、或删一针同时记了体重，删掉的会被补回来。
  //   只在有删除时才带：平时不带，另一台手机刚记的几条要是这边没有，后台那道兜底还能替我们补回来。线上 v98 不认这个键、无害。
  if ((d.delIds || []).length && (prof.health || prof.expenses || prof.walks)) payload.profileSync = 'authoritative';
  return payload;
}

// 后端同步：只推改过的块（profile 浅合并）；失败静默、保留 dirty 下次再推。
//   🔴 本机没和服务器对过 → 不推，先对（ensureFresh 灌完会自己推）。返回 Promise<是否推上去了>。
// ── 推送（2026-09-30 · 家人一起养第二期 2a）───────────────────────────────────────────
//   🔴 健康记录改成「一条一条推」：以前整份 health 发上去，后端整块替换——同一个人两台手机先后记，
//      后记的那台手上没有先记的那条，一推就把它吞了；家人一起记会更糟。
//   现在先按条推健康记录（新增 / 改过的那几条 + 删掉的那几条 + 改过的文字格），走 /api/pet/health；
//   其余的（开销 / 遛弯 / 快记 / 档案字段）照旧走整份 PATCH。
//   退回整份写的几种情况（不丢数据，只是回到以前的写法）：
//     ① 老后台没有按条写的口子（404）——这次打开小程序里都不再试；
//     ② 这一类服务器上还有没编号的老记录（noIdKinds）——先整份写一次，写完就都有编号了；
//     ③ 老版本留下的改动（这一类没有 upIds，不知道改了哪几条）、本机这一类有没编号的、或一次要推的太多。
let _noHealthApi = false;
// fam＝家人在记（排 bug 5-12）：不因为「服务器上 / 本机有没编号的老记录」退回整份写——那几条老记录家人不碰，
//   按条写只推自己这几条就够了；整份写是主人的口子，家人发上去一定 403（以前就这样悄悄没推上、也不说）。
function _healthPlan(cur, fam) {
  const t = cur.touched || {};
  const kinds = Object.keys(t).filter((k) => k.indexOf('health.') === 0).map((k) => k.slice(7));
  if (!kinds.length) return null;
  const up = cur.upIds || {};
  const h = cur.health || {};
  const noId = cur.noIdKinds || [];
  const listKinds = kinds.filter((k) => HEALTH_LIST.indexOf(k) >= 0);
  const whole = _noHealthApi
    || listKinds.some((k) => (!fam && noId.indexOf(k) >= 0) || !Array.isArray(up[k]) || (!fam && (h[k] || []).some((r) => r && !r.id)))
    || kinds.some((k) => HEALTH_LIST.indexOf(k) < 0 && HEALTH_TEXT.indexOf(k) < 0);
  if (whole) return { whole: true, kinds };
  const ops = [];
  listKinds.forEach((k) => {
    const ids = up[k] || [];
    (h[k] || []).forEach((r) => { if (r && r.id && ids.indexOf(r.id) >= 0) ops.push({ op: 'upsert', kind: k, entry: r }); });
  });
  kinds.filter((k) => HEALTH_TEXT.indexOf(k) >= 0).forEach((k) => ops.push({ op: 'set', field: k, value: h[k] || '' }));
  (cur.delHealth || []).forEach((id) => ops.push({ op: 'remove', id: id }));
  if (ops.length > HEALTH_OPS_MAX) return { whole: true, kinds };
  return { whole: false, kinds, ops };
}
// 按条推健康记录。回 'done'（推上去了）/ 'whole'（要退回整份写）/ 'fail'（这次没推上，留着下次）
function _pushHealthOps(petId, cur, plan) {
  if (!plan.ops.length) return Promise.resolve('done');
  if (typeof api.healthOps !== 'function') return Promise.resolve('whole'); // 拿不到按条写的请求（老包 / 测试桩）→ 整份写
  const sent = clone(cur.health || {});
  const sentDel = (cur.delHealth || []).slice();
  return api.healthOps(petId, plan.ops).then(() => {
    bumpSeq(petId); // 同 _pushPatch：推完之前发出去的 /api/me 旧快照一律丢掉
    const now = store.getPetData(petId);
    const t = Object.assign({}, now.touched || {});
    const up = Object.assign({}, now.upIds || {});
    // 推送途中又改过的那一类不清（按类比签名），其余的清掉「没推上去」的记号
    plan.kinds.forEach((k) => {
      if (J(sent[k]) === J((now.health || {})[k])) { delete t['health.' + k]; delete up[k]; }
    });
    now.touched = t;
    now.upIds = up;
    now.delHealth = (now.delHealth || []).filter((id) => sentDel.indexOf(id) < 0);
    now.dirty = Object.keys(t).length > 0 || !!now.basicDirty;
    if (!now.dirty) now.delIds = [];
    store.setPetData(petId, now);
    return 'done';
  }).catch((e) => {
    if (e && e.status === 404) { _noHealthApi = true; return 'whole'; }
    // 服务器明确不收（家人已经不在这家了 / 没这个权限）：说一句，别再说「连上后会自动补上」（排 bug 5-12）
    if (e && e.status === 403) { _tipDenied(); return 'fail'; }
    return 'fail';
  });
}
function _tipDenied() {
  _lastTipAt = Date.now(); // 压住紧跟着的「记在手机上了」
  try { wx.showToast({ title: DENIED_TIP, icon: 'none', duration: 2600 }); } catch (e) {}
}
function pushToServer(petId, d) {
  if (!petId) return Promise.resolve(false);
  if (!isFresh(petId)) return ensureFresh(petId).then(() => false);
  const cur = d || store.getPetData(petId);
  const fam = !!_famPets[petId];
  const plan = _healthPlan(cur, fam);
  if (fam) {
    // 家人：只走按条写；要退回整份写的情况（老后台、改动太多……）这次不推，留着下次，绝不发整份 PATCH（排 bug 5-12）
    if (!plan) return Promise.resolve(true);
    if (plan.whole) return Promise.resolve(false);
    return _pushHealthOps(petId, cur, plan).then((r) => r === 'done');
  }
  const step = (plan && !plan.whole) ? _pushHealthOps(petId, cur, plan) : Promise.resolve(plan ? 'whole' : 'none');
  return step.then((r) => _pushPatch(petId, r !== 'whole').then((ok) => ok && r !== 'fail'));
}
// 整份 PATCH（健康记录以外的，或退回整份写时连健康记录一起）。noHealth＝这次不带 health。
function _pushPatch(petId, noHealth) {
  const cur = store.getPetData(petId);
  const payload = _payloadOf(cur, { noHealth: noHealth });
  if (!payload) return Promise.resolve(true);
  const prof = payload.profile;
  const sent = { h: prof.health, e: prof.expenses, w: prof.walks, y: prof.daily, b: cur.basicDirty ? cur.basic : null };
  const t0 = Object.assign({}, cur.touched || {});
  return api.updatePet(petId, payload)
    .then(() => {
      // 推上去了也要让改动计数加一（2026-09-19 复核补）：推送途中另一个页面发的 /api/me，服务器可能先读后写，
      //   回来的是不带这一笔的旧快照；而这时 touched 已经被下面清掉、计数又没变，seedFromServer 会拿旧快照把本机
      //   刚记的顶掉——下一笔再推，服务器上的这一笔也跟着没了。计数一变，推完之前发出去的快照一律丢掉。
      bumpSeq(petId);
      // 推送途中又改过的块不清（按块比签名），其余的清掉「没推上去」的记号。
      const now = store.getPetData(petId);
      const t = Object.assign({}, now.touched || {});
      const same = (a, b2) => a === undefined || J(a) === J(b2);
      Object.keys(t0).forEach((k) => {
        let ok = false;
        if (k.indexOf('health.') === 0) ok = prof.health !== undefined && same(sent.h, now.health);
        else if (k === 'expenses') ok = prof.expenses !== undefined && same(sent.e, now.expenses);
        else if (k === 'walks') ok = prof.walks !== undefined && same(sent.w, now.walks);
        else if (k === 'daily') ok = prof.daily !== undefined && same(sent.y, now.daily);
        else if (k.indexOf('basic.') === 0) ok = cur.basicDirty ? same(sent.b, now.basic) : J((cur.basic || {})[k.slice(6)]) === J((now.basic || {})[k.slice(6)]);
        if (ok) delete t[k];
      });
      now.touched = t;
      // 整份写了健康记录、而且推送途中没再改 → 按条写的记号也一起清（服务器那份现在就是本机这份，都有编号了）
      if (prof.health !== undefined && same(sent.h, now.health)) { now.upIds = {}; now.delHealth = []; now.noIdKinds = []; }
      if (cur.basicDirty && same(sent.b, now.basic)) now.basicDirty = false;
      now.dirty = Object.keys(t).length > 0 || !!now.basicDirty;
      if (!now.dirty) now.delIds = [];
      store.setPetData(petId, now);
      return true;
    })
    .catch(() => false);
}

// ── 走丢求助 / 扫牌拨号 / TA 回来了：只写 lost 这一块，等服务器回执（M-LOST-SYNC）──
//   patch 只写这次要改的键（如 {on:false, until:''} / {tagCall:false} / 半屏里那几项），
//   其余的以【服务器最新那份】为底——本机空 / 旧时不会把电话清空、把扫牌拨号翻回开着。
//   成功才写本机镜像（不动 touched/dirty）、bump 改动计数（防慢回来的旧 /api/me 把新值顶回去）。
//   返回 Promise<{ ok, lost?, kind? }>，kind：
//     offline  = 拿不到服务器那份当底子，请求根本没发出去 → 只能说「没连上、这次没存上」（服务器上现在是开是关也不知道）
//     rejected = 服务器明确没收（4xx）→ 可以如实说「没开成 / 还没关上」
//     unsure   = 超时 / 断网 / 5xx → 不知道存没存上，绝不给隐私上的假保证
function _lostBase(petId) {
  if (!isFresh(petId)) return ensureFresh(petId).then((ok) => (ok ? _serverLost[petId] || null : null));
  const cached = _serverLost[petId] || null;
  if (cached && Date.now() - (_serverLostAt[petId] || 0) < LOST_BASE_TTL) return Promise.resolve(cached);
  // 缓存旧了（或刚才不确定存没存上、被清掉了）：先重新问一次。问不到时有旧的就用旧的——
  //   这时 PATCH 多半也发不出去，真发出去了也和以前一样，不会比不问更糟。
  return refreshLost(petId).then((l) => l || cached);
}
// 只重新问一次服务器这只的 lost（本机其它资料不动）。拿不到 → null。
function refreshLost(petId) {
  if (!petId) return Promise.resolve(null);
  if (!isFresh(petId)) return ensureFresh(petId).then((ok) => (ok ? _serverLost[petId] || null : null));
  const lseq0 = _lostSeq[petId] || 0;
  return api.getMe().then((me) => {
    const pet = _findPet(me, petId);
    if (!pet) return null;
    // 问的这一会儿里刚存过走丢（saveLost 会让 _lostSeq 加一）：这份是存之前的，别拿它把刚存的顶回去。
    //   只看走丢自己的计数——日常记一笔、推上去都不相干，不该让这次问白问。
    if ((_lostSeq[petId] || 0) !== lseq0) return _serverLost[petId] || null;
    const profile = (pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
    const lost = _normLost(hasOwn(profile, 'lost') ? profile.lost : null);
    _setServerLost(petId, lost);
    const d = store.getPetData(petId);
    d.lost = lost;
    store.setPetData(petId, d);
    return lost;
  }).catch(() => null);
}
function saveLost(petId, patch) {
  if (!petId) return Promise.resolve({ ok: false, kind: 'rejected' });
  return _lostBase(petId).then((base) => {
    if (!base) return { ok: false, kind: 'offline' }; // 底子都没拿到，请求根本没发出去——服务器上什么都没变
    const next = _normLost(Object.assign({}, base, patch || {}));
    return api.updatePet(petId, { profile: { lost: next } }).then((r) => {
      const srv = r && r.pet && r.pet.profile && r.pet.profile.lost;
      const got = _normLost((srv && typeof srv === 'object') ? srv : next);
      _setServerLost(petId, got);
      _lostSeq[petId] = (_lostSeq[petId] || 0) + 1;
      bumpSeq(petId);
      const d = store.getPetData(petId);
      d.lost = got;
      store.setPetData(petId, d);
      return { ok: true, lost: got };
    }, (err) => {
      const status = Number(err && err.status) || 0;
      const data = (err && err.data) || {};
      let kind = 'unsure';
      if (status === 422 && data.failClosed) kind = 'secfail';
      else if (status === 422 && data.code === 'content_blocked') kind = 'blocked';
      else if (status >= 400 && status < 500) kind = 'rejected';
      // 不知道存没存上 → 下次用之前先重新问服务器；这之前已经发出去的那次问也作废（它可能读在这次写之前）
      if (kind === 'unsure') { delete _serverLost[petId]; _lostSeq[petId] = (_lostSeq[petId] || 0) + 1; }
      return { ok: false, kind: kind };
    });
  });
}
// 这次打开期间最近一次从服务器拿到的 lost；不知道（没对过 / 刚才没确认存没存上）→ null。
function serverLost(petId) {
  return (isFresh(petId) && _serverLost[petId]) || null;
}

module.exports = {
  mutate, mutateHealth, pushToServer, bumpSeq, currentSeq, seqSnapshot,
  seedFromServer, ensureFresh, isFresh, saveLost, serverLost, refreshLost,
  OFFLINE_TIP,
  DENIED_TIP,
};
