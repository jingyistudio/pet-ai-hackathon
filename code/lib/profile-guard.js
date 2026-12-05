// lib/profile-guard.js —— 「手机上空的 / 旧的资料，别整份盖掉服务器」的后台兜底（2026-09-19 · v99）。
//
// 起因（09-19 全盘体检 P0，线上正式版 1.2.2 就有）：
//   小程序 utils/pet-records.js 的 mutate 每记一笔，就把【本机】这只宠物的 health / expenses / walks /
//   daily / lost 整块推上来；api/pets/[petId].js 用 `profile || 新值` 按第一层整键替换。
//   本机没有这只的数据时（换手机、重装、清缓存、退出过登录），store.js _normPetData 给的是全空的 health
//   和默认 lost（走丢关、电话空、扫牌拨号开）——于是在首页记一笔体重，服务器上的疫苗、驱虫、体重、账本
//   被整份换成「只剩这一笔」，主人关掉的扫牌拨号也被重新打开。本机数据是旧的（另一台手机刚记过）同理。
//   新版小程序会在前端根治（写之前先和服务器对一次）；但还在用 1.2.2 / 1.2.1 的人前端修不到，只能后台挡。
//
// 判法的出发点（宁可让一条删掉的记录回来，也不能让一整份档案没了）：
//   老版本小程序里【一个动作只改一处】——删一条记录、清空一栏文字、加一条记录、开关一次走丢，各推一次。
//   所以一次请求比库里「少了两样以上」，或者「这边少了一样、那边又多了一样」，就不是主人的一个动作，
//   而是手机上那份是空的 / 旧的。
//
//   ① 先只量不改：这次请求比库里少了什么（losses）、多了什么（added），各在哪一段。
//      · 少了：库里有、请求里没有的记录（每类健康记录、账本、遛宠；按 id 认，老数据没 id 就按除 id 外的整条内容认）、
//        被清空的文字（过敏、病史、医院〔名称和电话算一样〕、绝育）、按天计次里没了的日子。
//      · 多了：请求里有、库里没有的记录（空本机上刚记的那一笔就是这种）。
//   ② 判「空的 / 旧的本机」：少了 ≥ 2 样；或者少了 1 样、同时在【别的段】多了东西。
//      只少 1 样 → 照请求（那就是正常的「删一条 / 清空一栏」）；同一段里少一条又多一条也照请求（编辑没 id 的老记录就是这样）。
//   ③ 判成空 / 旧本机 → 所有段里少了的都补回去（不只是少得多的那一段——以前一类只剩 1 条的会漏补，2026-09-19 复核修），
//      被清空的文字留库里的；请求里有的照请求（编辑、刚记的那一笔都生效）。
//   ④ lost：请求里的走丢设置和「本机没数据时的默认值」一模一样（走丢关、电话 / 微信 / 留言 / 时限全空、扫牌拨号开），
//      而库里不是默认值，【并且同一个请求里还动了别的】（① 量出少了或多了任何一样）→ 整份保留库里的。
//      ⚠️ 必须要这条证据（调度台 09-19 核出）：1.2.2 里主人自己在走丢半屏清空电话和微信、关掉走丢、拨号保持开，
//      存出来的正好也是这份默认值——那是主人要撤掉自己的电话，不能被挡（挡了＝删不掉自己的号、扫牌还能打到他）。
//      走丢那几个开关在老版本里都是【单独一次推送】，那次请求里别的段和库里一致，量不出任何增减。
//      2026-09-19 复核把证据从「补回过东西 / health 全空」放宽成「动了别的」：换手机后记一笔体重的人
//      （库里每类只有 0～1 条）以前挡不住，关掉的扫牌拨号会被悄悄重新打开。
//      代价：上一次推送失败、手机上还攒着没推上去的记录时，主人再去「清空电话微信并关走丢」会被当成顺手带上来的、这次不生效
//      （下次打开资料页能看到还开着，再关一次就行）；库里一条记录、一个字都没有，本机又是空的，还是认不出来——
//      这两种等新版前端根治（日常记一笔不再带 lost）。
//      走丢从关到开（on:false→true）不在这里挡：老版本开走丢也是这样推的，挡了会让真走丢的求助发不出去（09-19 已定）。
//   新版前端确实要整份覆盖时，在请求体里带 profileSync: 'authoritative' 就跳过本兜底。
//
// 只数内存、不碰 DB：触发次数挂在 /healthz 的 profileGuard 上，上线后看数就知道这件事有多常见。

const LIST_KEYS_HEALTH = ['vaccines', 'deworming', 'cares', 'symptoms', 'poops', 'medications', 'weights'];
// 文字按「主人一次能清空的一栏」分组：医院那张表名称和电话一起填、一起清，算一样。
const TEXT_UNITS_HEALTH = [['allergies'], ['history'], ['vetName', 'vetPhone'], ['sterilized']];
const LIST_KEYS_TOP = ['expenses', 'walks'];
const DAILY_KEYS = ['food', 'water'];
const MISSING_THRESHOLD = 2;

const stats = {
  checked: 0,       // 进来过几次带 profile 的 PATCH
  guarded: 0,       // 其中几次动过手（至少保住了一段）
  sections: {},     // 每段被保住的次数：health.vaccines / expenses / lost …
  restoredItems: 0, // 一共补回了多少条记录
  authoritative: 0, // 新版前端显式要求整份覆盖、跳过兜底的次数
  lastAt: '',
};

export function profileGuardStats() {
  return { ...stats, sections: { ...stats.sections } };
}

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

// 稳定的整条内容签名（键排序），给没 id 的老记录做身份。
function sig(v) {
  if (Array.isArray(v)) return '[' + v.map(sig).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + sig(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
function idKey(item) {
  return (isObj(item) && typeof item.id === 'string' && item.id) ? 'id:' + item.id : '';
}
// 除 id 以外的整条内容。资料页打开时会给没 id 的老记录现补一个 id（petdata ensureIds），
//   推上来就带着 id 了——只按 id 认会把库里那几条当成「少了」，补回去就成了两份（2026-09-19 复核修）。
function contentKey(item) {
  if (!isObj(item)) return 'sig:' + sig(item);
  const rest = {};
  Object.keys(item).forEach((k) => { if (k !== 'id') rest[k] = item[k]; });
  return 'sig:' + sig(rest);
}

// 请求里的列表 vs 库里的列表 → { missing:[库里有、请求没有], added:请求有、库里没有的条数 }。
function diffList(incoming, stored) {
  const inc = Array.isArray(incoming) ? incoming : [];
  const sto = Array.isArray(stored) ? stored : [];
  const index = (list) => {
    const ids = new Set(); const content = new Set();
    list.forEach((it) => { const k = idKey(it); if (k) ids.add(k); content.add(contentKey(it)); });
    return { ids, content };
  };
  const inIdx = index(inc); const stIdx = index(sto);
  const present = (it, idx) => { const k = idKey(it); return (!!k && idx.ids.has(k)) || idx.content.has(contentKey(it)); };
  return {
    missing: sto.filter((it) => !present(it, inIdx)),
    added: inc.filter((it) => !present(it, stIdx)).length,
  };
}

// 和 miniprogram/utils/store.js _normPetData 本机没数据时给的 lost 一模一样（再经 lib/pet-profile.js cleanLost 洗过）。
function isDefaultLost(l) {
  return isObj(l) && l.on === false && !l.phone && !l.wechat && !l.note && !l.until && l.tagCall !== false;
}

// 入口：incoming＝cleanProfile 洗过的请求 profile；stored＝库里现在的 profile。
//   返回 { profile, guarded:[段名] }。profile 是新对象，不改入参。
export function guardProfileOverwrite(incoming, stored, opts = {}) {
  if (!isObj(incoming)) return { profile: incoming, guarded: [] };
  stats.checked += 1;
  if (opts.authoritative) { stats.authoritative += 1; return { profile: incoming, guarded: [] }; }
  const st = isObj(stored) ? stored : {};
  // 上限和 lib/pet-profile.js 的 MAX_HEALTH_ITEMS / MAX_LEDGER_ITEMS 一致（补回去之后也不能超）。
  const cap = Object.assign({ health: 120, ledger: 500 }, opts.caps || {});

  // ① 先只量不改
  let losses = 0;
  const lossSections = new Set();
  const addSections = new Set();
  const listFixes = []; // { section, missing, apply(list) }
  const noteList = (section, inList, stList, limit, apply) => {
    if (!Array.isArray(inList)) return;
    const d = diffList(inList, stList);
    if (d.missing.length) { losses += d.missing.length; lossSections.add(section); listFixes.push({ section, inList, missing: d.missing, limit, apply }); }
    if (d.added) addSections.add(section);
  };

  const inH = isObj(incoming.health) ? incoming.health : null;
  const stH = isObj(st.health) ? st.health : {};
  const h = inH ? { ...inH } : null;
  const clearedTexts = [];
  if (h) {
    LIST_KEYS_HEALTH.forEach((k) => noteList('health.' + k, h[k], stH[k], cap.health, (list) => { h[k] = list; }));
    TEXT_UNITS_HEALTH.forEach((unit) => {
      const keys = unit.filter((k) => has(h, k) && !h[k] && typeof stH[k] === 'string' && stH[k]);
      if (keys.length) { losses += 1; lossSections.add('health.' + unit[0]); clearedTexts.push(...keys); }
    });
  }
  const out = { ...incoming };
  LIST_KEYS_TOP.forEach((k) => {
    if (!has(incoming, k)) return;
    noteList(k, incoming[k], st[k], cap.ledger, (list) => { out[k] = list; });
  });
  const dy = isObj(incoming.daily) ? { ...incoming.daily } : null;
  const dailyFixes = [];
  if (dy && isObj(st.daily)) {
    DAILY_KEYS.forEach((k) => {
      if (!isObj(dy[k]) || !isObj(st.daily[k])) return;
      const missing = Object.keys(st.daily[k]).filter((day) => !has(dy[k], day));
      if (missing.length) { losses += missing.length; lossSections.add('daily.' + k); dailyFixes.push({ k, missing }); }
    });
  }

  // ② 判「空的 / 旧的本机」
  const crossAdd = [...addSections].some((s) => !lossSections.has(s));
  const stale = losses >= MISSING_THRESHOLD || (losses >= 1 && crossAdd);

  const guarded = [];
  let restoredItems = 0;
  // ③ 补回：所有段里少了的都补，文字留库里的
  if (stale) {
    listFixes.forEach((f) => {
      f.apply(f.inList.concat(f.missing).slice(0, f.limit));
      restoredItems += f.missing.length;
      guarded.push(f.section);
    });
    clearedTexts.forEach((k) => { h[k] = stH[k]; guarded.push('health.' + k); });
    dailyFixes.forEach((f) => {
      const m = { ...dy[f.k] };
      f.missing.forEach((day) => { m[day] = st.daily[f.k][day]; });
      dy[f.k] = m;
      restoredItems += f.missing.length;
      guarded.push('daily.' + f.k);
    });
  }
  if (h) out.health = h;
  if (dy) out.daily = dy;

  // ④ lost
  const touchedOthers = losses > 0 || addSections.size > 0;
  if (touchedOthers && isObj(incoming.lost) && isObj(st.lost) && isDefaultLost(incoming.lost) && !isDefaultLost({ ...st.lost, on: !!st.lost.on })) {
    delete out.lost; // 这一段不写 = 库里那份原样保留（profile 是按第一层键合并的）
    guarded.push('lost');
  }

  if (guarded.length) {
    stats.guarded += 1;
    stats.restoredItems += restoredItems;
    guarded.forEach((g) => { const top = g.split('.')[0]; stats.sections[top] = (stats.sections[top] || 0) + 1; });
    stats.lastAt = new Date().toISOString();
  }
  return { profile: out, guarded };
}

export default { guardProfileOverwrite, profileGuardStats };
