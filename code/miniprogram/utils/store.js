/**
 * utils/store.js · 周边购物车 / 订单本地存储（建设期无后端，用 wx.storage 持久化）。
 * 云托管后由 /api/orders 等真实接口替换本文件（收口于此，页面不直接碰 storage）。
 * 金额一律「分」整数（CLAUDE.md）。支付动作仍走 stub（真实 wx.requestPayment 在云托管包）。
 */
const { request } = require('./request'); // 日记补同步 resyncPendingLogs 用

const CART_KEY = 'mm_cart';
const ORDERS_KEY = 'mm_orders';

function getCart() {
  try { return wx.getStorageSync(CART_KEY) || []; } catch (e) { return []; }
}
function saveCart(items) {
  try { wx.setStorageSync(CART_KEY, items || []); } catch (e) {}
}
// item: { id, spec, name, priceFen, img }
function addToCart(item) {
  const items = getCart();
  const spec = item.spec || '';
  const i = items.findIndex((x) => x.id === item.id && (x.spec || '') === spec);
  if (i >= 0) items[i].qty += item.qty || 1;
  else items.push(Object.assign({ qty: 1 }, item, { spec: spec }));
  saveCart(items);
  return items;
}
function setQty(index, delta) {
  const items = getCart();
  if (items[index]) {
    items[index].qty = Math.max(1, items[index].qty + delta);
    saveCart(items);
  }
  return items;
}
function removeAt(index) {
  const items = getCart();
  if (index >= 0 && index < items.length) items.splice(index, 1);
  saveCart(items);
  return items;
}
function clearCart() { saveCart([]); }
function cartCount() { return getCart().reduce((s, it) => s + (it.qty || 1), 0); }
function cartTotalFen(items) {
  return (items || getCart()).reduce((s, it) => s + it.priceFen * (it.qty || 1), 0);
}

// 订单状态机：created(已下单/待发货 pending) → shipped(已发货) → done(已完成)。本批 stub 支付落 pending。
function getOrders() {
  try { return wx.getStorageSync(ORDERS_KEY) || []; } catch (e) { return []; }
}
// order: { no, items, amount, status, statusType, date, img }
function addOrder(order) {
  const orders = getOrders();
  orders.unshift(order);
  try { wx.setStorageSync(ORDERS_KEY, orders); } catch (e) {}
  return order;
}

// 我的宠物（本地，建设期；云托管后由 /api/me 真实数据替换）。
// 记录 { name, avatar(IP图), persona, video(会动主页视频 URL，由 pipeline 产出，未就绪为空) }。
const MYPET_KEY = 'mm_mypet';
function getMyPet() {
  try { return wx.getStorageSync(MYPET_KEY) || null; } catch (e) { return null; }
}
function setMyPet(pet) {
  try { wx.setStorageSync(MYPET_KEY, pet || null); } catch (e) {}
  // ① 加号 bug 修：存真实宠物(带 id)即写本地标记，保证 tabbar 加号判定 hasPet=true → 点加号进日记、不误跳新建第二只。
  // 覆盖所有存宠物入口(candidate 新建 / 宠物房 getMe 加载[pet.js:204] / 改名换景 / 分享回填)；setMyPet(null)=登出不写。
  try {
    if (pet && pet.id) { wx.setStorageSync('mm_pet_created', 1); wx.setStorageSync('mm_pet_id', pet.id); }
  } catch (e) {}
  return pet;
}
// 「切到这只、进首页」之前顺手写进秒开缓存的那份（2026-10-19 · 豆豆闪跳）。
//   以前三处（「我的」页 / 身份牌页 / 封面页）只存 id、名字、大图——首页拿它秒开，舞台先摆一层构图不同的大图，再缩成会动版。
//   p 是 /api/me 给的那只（或带着 idleWebp / idleGif / poster 的列表行）：知道有没有会动版（带了这几个键）就一起存，首页可以直接摆对；
//   不知道（没带这几个键）就只存名字和图、不带 idleAnim 键——首页认得出这是不完整的，不拿它摆舞台（pages/pet/pet.js loadPet）。
function setMyPetLite(p) {
  if (!p || !p.id) return null;
  const lite = { id: p.id, name: p.name || '我的宝贝', avatar: p.avatar || p.imageUrl || p.img || '', persona: null };
  const known = Object.prototype.hasOwnProperty.call(p, 'idleWebp') || Object.prototype.hasOwnProperty.call(p, 'idleGif');
  if (known) {
    const webp = p.idleWebp || '';
    const gif = p.idleGif || '';
    let anim = '';
    try { anim = require('./petMedia').pickAnim(webp, gif) || ''; } catch (e) { anim = webp || gif; }
    Object.assign(lite, { idleAnim: anim, idleAnimGif: gif, idleWebp: webp, idleGif: gif, poster: p.poster || '' });
  }
  return setMyPet(lite);
}
function setMyPetVideo(url) {
  const p = getMyPet();
  if (p) { p.video = url; setMyPet(p); }
  return p;
}

// 最近遇见只存在当前设备：打开公开主页后的轻量回访记录，不是关注、不会传给主人。
// 放进已有的 store 模块，避免开发者工具在「忽略未使用文件」模式下漏打包新增 utils 文件。
const RECENT_ENCOUNTERS_KEY = 'mm_recent_encounters_v1';
const RECENT_ENCOUNTERS_MAX = 20;
const RECENT_ENCOUNTERS_TTL = 30 * 24 * 60 * 60 * 1000;
function listRecentEncounters() {
  try {
    const raw = wx.getStorageSync(RECENT_ENCOUNTERS_KEY);
    const all = Array.isArray(raw) ? raw : [];
    const min = Date.now() - RECENT_ENCOUNTERS_TTL;
    const clean = all.filter((x) => x && x.petId && Number(x.seenAt) >= min)
      .sort((a, b) => Number(b.seenAt) - Number(a.seenAt))
      .slice(0, RECENT_ENCOUNTERS_MAX);
    if (clean.length !== all.length) wx.setStorageSync(RECENT_ENCOUNTERS_KEY, clean);
    return clean;
  } catch (e) { return []; }
}
function recordRecentEncounter(pet) {
  if (!pet || !pet.petId) return listRecentEncounters();
  const item = {
    petId: String(pet.petId), name: String(pet.name || '这位朋友'), persona: String(pet.persona || ''),
    image: String(pet.image || ''), official: pet.official === true, seenAt: Date.now(),
  };
  const next = [item].concat(listRecentEncounters().filter((x) => x.petId !== item.petId)).slice(0, RECENT_ENCOUNTERS_MAX);
  try { wx.setStorageSync(RECENT_ENCOUNTERS_KEY, next); } catch (e) {}
  return next;
}

// 多宠物：当前「在玩的是哪只」(本地优先)。空 → 默认用 /api/me 的第一只。切换/新建宠物时写入。
//   宠物房按它从 /api/me 的 pets[] 里挑当前这只；找不到(被删)→回退第一只并清掉本值。
const ACTIVE_PET_KEY = 'mm_active_pet_id';
function getActivePetId() { try { return wx.getStorageSync(ACTIVE_PET_KEY) || ''; } catch (e) { return ''; } }
function setActivePetId(id) {
  try { if (id) wx.setStorageSync(ACTIVE_PET_KEY, id); else wx.removeStorageSync(ACTIVE_PET_KEY); } catch (e) {}
  return id || '';
}

// 退出登录 / 返回访客模式：清掉本地宠物 + 内测码 + 落点标记，回到「新用户」态。
// 内测期是微信 x-wx-openid 自动登录、没有账号密码，所以"退出"= 清本地状态、重置为初次访客。
// 🔴 mm_owner_dirty 必须跟 mm_owner 一起清（2026-09-19 · petdata-11）：它是「主人信息上次没同步上去」的补推标记。
//   只清了资料不清标记，下次打开「主人信息」会把这台手机上已经清空的那份当最新的推上去——
//   退出登录不换微信身份，云端还是同一个人：电话、微信、备用联系人、急诊医院被整份清空，身份牌扫码拨号跟着失效。
function logout() {
  ['mm_mypet', 'mm_pet_created', 'mm_pet_id', 'mm_active_pet_id', 'mm_beta_ok', 'mm_pet_visited', 'mm_token', 'mm_boarding', 'mm_address', 'mm_petdata', 'mm_owner', 'mm_owner_dirty', 'mm_circle_member', 'mm_anon_id']
    .forEach((k) => { try { wx.removeStorageSync(k); } catch (e) {} });
  try {
    const app = getApp();
    if (app && app.globalData) { app.globalData.betaOk = false; app.globalData.genInput = null; app.globalData.token = ''; }
  } catch (e) {}
}

// 寄养照护卡的本机草稿：只是做卡页秒开用的缓存；朋友真正看到的那张在服务端 pets.profile.boarding（做卡页 _snapshotNow 写）。
//
// 🔴 2026-09-19 M-CARE-MIX：本机草稿按宝贝分开存。以前全 App 只有一份、不分是哪只——养两只的人给 A 点过「怎么喂 / 千万别喂」，
//   切到 B 进这一页，看到的全是 A 的，一秒后还被自动存成 B 的照护卡，朋友拿到的是另一只的忌口和喂法。
//   现在同一个键里放 { v: 2, byPet: { [petId]: 草稿 } }，草稿 = { sel, custom, feedWhat, returnDate, note, recapOff }。
//   键名故意不换：退出登录那份清理名单（logout）照旧能清掉，不用改。
//   老版本留下的那份不分宝贝的平铺草稿（没有 v:2）不再直接给任何一只用：legacyBoarding() 交给页面，
//   页面拿到宝贝名单后判断归谁（只有 1 只＝给它；多只＝只给服务端那张和它一模一样的那只），然后 dropLegacyBoarding() 丢掉。
const BOARDING_KEY = 'mm_boarding';
function _boardingRaw() {
  try { return wx.getStorageSync(BOARDING_KEY) || null; } catch (e) { return null; }
}
function _isBoardingV2(raw) { return !!(raw && typeof raw === 'object' && raw.v === 2 && raw.byPet && typeof raw.byPet === 'object'); }
function _isLegacyBoarding(raw) { return !!(raw && typeof raw === 'object' && !Array.isArray(raw) && raw.v !== 2 && Object.keys(raw).length); }
// 这只宝贝自己的草稿；没有就是 {}。不传 petId 一律给空的——绝不再拿「不知道是哪只的」那份凑数。
function getBoarding(petId) {
  if (!petId) return {};
  const raw = _boardingRaw();
  return (_isBoardingV2(raw) && raw.byPet[petId]) || {};
}
function setBoarding(petId, card) {
  if (!petId) return card;
  const raw = _boardingRaw();
  const next = _isBoardingV2(raw) ? raw : { v: 2, byPet: {} };
  // 还没认领的老草稿先原样捎着（不然页面还没拿到宝贝名单、人先点了一下，它就被冲掉了）
  if (!_isBoardingV2(raw) && _isLegacyBoarding(raw)) next.legacy = raw;
  next.byPet[petId] = card || {};
  try { wx.setStorageSync(BOARDING_KEY, next); } catch (e) {}
  return card;
}
// 老版本那份不分宝贝的草稿（还没认领的）；没有就是 null。
function legacyBoarding() {
  const raw = _boardingRaw();
  if (_isBoardingV2(raw)) return _isLegacyBoarding(raw.legacy) ? raw.legacy : null;
  return _isLegacyBoarding(raw) ? raw : null;
}
function dropLegacyBoarding() {
  const raw = _boardingRaw();
  try {
    if (_isBoardingV2(raw)) { if (raw.legacy) { delete raw.legacy; wx.setStorageSync(BOARDING_KEY, raw); } }
    else if (raw) wx.setStorageSync(BOARDING_KEY, { v: 2, byPet: {} });
  } catch (e) {}
}

// 主人信息（本地，owner 级，填一次到处带）：寄养卡「紧急联系」+ 走失模式 都从这带出，不必各填一遍。
//   { phone(联系电话), wechat(微信), backup(备用联系人), emergencyVet(24h 急诊医院), canTreat(可先送医、费用我承担) }
const OWNER_KEY = 'mm_owner';
function getOwner() {
  try {
    const o = wx.getStorageSync(OWNER_KEY) || {};
    return { phone: o.phone || '', wechat: o.wechat || '', backup: o.backup || '', emergencyVet: o.emergencyVet || '', canTreat: !!o.canTreat };
  } catch (e) { return { phone: '', wechat: '', backup: '', emergencyVet: '', canTreat: false }; }
}
function setOwner(o) {
  const v = { phone: (o && o.phone) || '', wechat: (o && o.wechat) || '', backup: (o && o.backup) || '', emergencyVet: (o && o.emergencyVet) || '', canTreat: !!(o && o.canTreat) };
  try { wx.setStorageSync(OWNER_KEY, v); } catch (e) {}
  return v;
}

// 收货地址（本地记一份，下次结算自动带出；可在「我的」或结算页编辑）。
// 中等方案：单条地址（非多地址簿）。{ name(收货人), phone(手机), detail(详细地址) }
const ADDRESS_KEY = 'mm_address';
function getAddress() {
  try { return wx.getStorageSync(ADDRESS_KEY) || null; } catch (e) { return null; }
}
function setAddress(addr) {
  try { wx.setStorageSync(ADDRESS_KEY, addr || null); } catch (e) {}
  return addr;
}

// 周边个性化效果图缓存（本地，按「宠物+SKU」记一份生成好的 URL）。
// 让用户回到商品页/商店列表能立刻看到自己那张，不必重新生成；换形象后「重新生成」会覆盖。
const MOCKUP_KEY = 'mm_mockups';
function _mockKey(petId, sku) { return (petId || 'anon') + ':' + (sku || ''); }
function getMockup(petId, sku) {
  try { const m = wx.getStorageSync(MOCKUP_KEY) || {}; return m[_mockKey(petId, sku)] || ''; } catch (e) { return ''; }
}
function setMockup(petId, sku, url) {
  try { const m = wx.getStorageSync(MOCKUP_KEY) || {}; if (url) m[_mockKey(petId, sku)] = url; else delete m[_mockKey(petId, sku)]; wx.setStorageSync(MOCKUP_KEY, m); } catch (e) {}
  return url;
}

// 宠物日记本地持久（日记一期）：按 petId 存数组（倒序，最新在前），立即可用；后端 /api/logs 为权威，异步同步。
// entry: { id, petId, date(YYYY-MM-DD), createdAt, type, text, photos[](http url), source, synced }
const LOGS_KEY = 'mm_logs';
const LOG_DELETED_KEY = 'mm_logs_deleted';
function _allLogs() { try { return wx.getStorageSync(LOGS_KEY) || {}; } catch (e) { return {}; } }
function _saveAllLogs(m) { try { wx.setStorageSync(LOGS_KEY, m); } catch (e) {} }
function _allDeletedLogs() { try { return wx.getStorageSync(LOG_DELETED_KEY) || {}; } catch (e) { return {}; } }
function _saveAllDeletedLogs(m) { try { wx.setStorageSync(LOG_DELETED_KEY, m); } catch (e) {} }
function _deletedMap(petId) {
  const all = _allDeletedLogs();
  const raw = (petId && all[petId]) || {};
  const now = Date.now();
  const ttl = 30 * 24 * 60 * 60 * 1000;
  let changed = false;
  Object.keys(raw).forEach((id) => {
    if (!raw[id] || now - Number(raw[id]) > ttl) { delete raw[id]; changed = true; }
  });
  if (changed && petId) { all[petId] = raw; _saveAllDeletedLogs(all); }
  return raw;
}
function getDeletedLogIds(petId) { return Object.keys(_deletedMap(petId)); }
function getLogs(petId) { return (petId && _allLogs()[petId]) || []; }
function addLog(petId, entry) {
  if (!petId || !entry) return getLogs(petId);
  const m = _allLogs(); const arr = (m[petId] || []).slice(); arr.unshift(entry);
  m[petId] = arr.slice(0, 500); _saveAllLogs(m); return m[petId]; // 本地上限 500，防无界
}
function updateLog(petId, id, patch) {
  if (!petId || !id) return getLogs(petId);
  const m = _allLogs(); const arr = (m[petId] || []).slice();
  const i = arr.findIndex((l) => l && l.id === id);
  if (i >= 0) { arr[i] = Object.assign({}, arr[i], patch); m[petId] = arr; _saveAllLogs(m); }
  return getLogs(petId);
}
// 用后端权威列表刷新本地：保留本地未同步(synced===false)条目在前，其余以后端为准；按 id 去重。
function setLogs(petId, serverLogs) {
  if (!petId || !Array.isArray(serverLogs)) return getLogs(petId);
  const m = _allLogs();
  const deleted = _deletedMap(petId);
  const localById = {}; (m[petId] || []).forEach((l) => { if (l && l.id) localById[l.id] = l; });
  const unsynced = (m[petId] || []).filter((l) => l && l.synced === false && !deleted[l.id]);
  const seen = {}; const out = [];
  unsynced.concat(serverLogs.filter((l) => !(l && l.id && deleted[l.id]))).forEach((l) => {
    if (l && l.id && !seen[l.id]) {
      seen[l.id] = 1;
      // P2-9 标签：后端暂无 tags 列、刷新回来的后端条目不带标签 → 用本地已存标签兜底，刷新/换页不丢（标签是本地优先）。
      const loc = localById[l.id];
      if (loc && Array.isArray(loc.tags) && loc.tags.length && !(Array.isArray(l.tags) && l.tags.length)) {
        out.push(Object.assign({}, l, { tags: loc.tags }));
      } else out.push(l);
    }
  });
  m[petId] = out.slice(0, 500); _saveAllLogs(m); return m[petId];
}
// 删一条日记（本地）：按 id 移除。后端删除由调用方另发 DELETE /api/logs（已同步的真实 id）。
function delLog(petId, id) {
  if (!petId || !id) return getLogs(petId);
  markLogDeleted(petId, id);
  const m = _allLogs();
  m[petId] = (m[petId] || []).filter((l) => !(l && l.id === id));
  _saveAllLogs(m); return m[petId];
}
function markLogDeleted(petId, id) {
  if (!petId || !id) return;
  const all = _allDeletedLogs();
  const m = all[petId] || {};
  m[id] = Date.now();
  all[petId] = m;
  _saveAllDeletedLogs(all);
}
// 弱网补同步：把还没同步上后端的日记(synced===false)静默逐条补发，成功落回 synced:true。resolve 补上的条数。
//   · 每次最多补 3 条，失败保留下次再试；_resyncing 防并发重入（多个页面同时触发只跑一份）。
//   · l_ 开头本地 id = 新建没落库 → POST；真实 UUID id = 编辑没同步上 → PATCH（照 log 页发法，防重复建条）。
//   · 私照本地存的是 COS key（pets/<petId>/private/… 非 http，发日记时先传好）——补同步时【必须原样带上】。
//     ⚠️ 旧代码只留 http 会把私照 key 剔光 → 带文字条补成纯文字（照片永久消失）、纯照片条被下一行空守卫丢弃，
//     这正是「私密带图存成纯文字/整条不出现」的元凶之一。放行 http(s) 公网直链 + pets/ 私域 key（与后端白名单一致）。
//   · 没文字也没照片的纯标签条目后端会拒（空日记 400），跳过不补、留在本地。
//   · 刚写的（90 秒内）先不补：原始请求可能还在路上（超时 60s），避免补发撞车重复落库。
let _resyncing = false;
function resyncPendingLogs(petId) {
  if (!petId || _resyncing) return Promise.resolve(0);
  const deleted = _deletedMap(petId);
  const now = Date.now();
  const pending = getLogs(petId)
    .filter((l) => {
      if (!l || !l.id || l.synced !== false || deleted[l.id]) return false;
      const t = new Date(l.updatedAt || l.createdAt || 0).getTime();
      return !(t > 0) || now - t > 90 * 1000;
    })
    .map((l) => Object.assign({}, l, { photos: (Array.isArray(l.photos) ? l.photos : []).filter((p) => /^https?:\/\//i.test(p) || /^pets\/[^/]+\//.test(p)) }))
    .filter((l) => (l.text || '').trim() || l.photos.length)
    .slice(0, 3);
  if (!pending.length) return Promise.resolve(0);
  _resyncing = true;
  let done = 0;
  const sendOne = (l) => {
    const data = { petId, date: l.date, type: l.type, text: l.text || '', photos: l.photos, tags: Array.isArray(l.tags) ? l.tags : [], source: l.source || 'manual' };
    const isServerId = /^[0-9a-f]{8}-/i.test(l.id);
    if (isServerId) data.id = l.id;
    return request('/api/logs', { method: isServerId ? 'PATCH' : 'POST', data })
      .then((r) => {
        // 请求成功即视为已落库（回包缺 log 也别再补发，防重复）；有回包就合并成服务端版本（后端暂无 tags 列→保住本地标签）。
        const patch = (r && r.log)
          ? Object.assign({}, r.log, { tags: (Array.isArray(r.log.tags) && r.log.tags.length) ? r.log.tags : data.tags, synced: true })
          : { synced: true };
        updateLog(petId, l.id, patch);
        done += 1;
      })
      .catch(() => {}); // 失败保留 synced:false，下次再试（全程静默）
  };
  return pending.reduce((p, l) => p.then(() => sendOne(l)), Promise.resolve())
    .then(() => { _resyncing = false; return done; })
    .catch(() => { _resyncing = false; return done; });
}

// 养宠数据（实用记录版 · 执行端 B）本地持久：按 petId 存 { health, expenses, walks, dirty }。
//   本地优先秒显 + 后端 /api/me 的 pet.profile 为权威（部署后）；离线/后端未部署时本地兜底不丢。
//   dirty=有未同步改动 → 下次进来别被「还没接住这次改动的旧后端数据」覆盖（见 petdata 页 mergeServer）。
// 🔒 去数值化红线：只存实用记录（疫苗/用药/开销/遛宠…），绝不存分数/连续天数/积分/亲密度。
const PETDATA_KEY = 'mm_petdata';
function _emptyHealth() {
  return { vaccines: [], deworming: [], medications: [], weights: [], symptoms: [], cares: [], allergies: '', history: '', vetName: '', vetPhone: '', sterilized: '' };
}
function _normPetData(d) {
  d = d || {};
  const h = d.health || {};
  const dy = d.daily || {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  const map = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  return {
    health: {
      vaccines: arr(h.vaccines),
      deworming: arr(h.deworming),
      medications: arr(h.medications),
      weights: arr(h.weights),
      // symptoms=「TA 今天不太对劲」的现象记录（2026-07-30 新增）。
      //   ⚠️ 这份白名单是硬门：漏加一个键，每次读写都会被静默丢掉，页面上看着像"存不进去"
      //   却什么错都不报（species/color 踩过同款，见本函数下面 basic 那条注释）。
      symptoms: arr(h.symptoms),
      // poops=便便记录（2026-08-09）：一条=一次排便，带照片+性状+异常。⚠️ 白名单三处必须同步：
      //   这里 / lib/pet-profile.js cleanHealth / 前端记录界面（漏一处就静默丢数据，今天已踩过一次）。
      poops: arr(h.poops),
      // cares=洗澡/剪指甲/体检这类周期护理（2026-07-30）。带 next 字段，跟疫苗驱虫一起被
      //   soonestDue 扫进「接下来」——性质本来就一样：有周期、会忘、忘了有后果。
      cares: arr(h.cares),
      allergies: h.allergies || '',
      history: h.history || '',
      vetName: h.vetName || '',
      vetPhone: h.vetPhone || '',
      sterilized: h.sterilized || '',
    },
    expenses: arr(d.expenses),
    walks: arr(d.walks),
    // 今日快记：按天计次（饮食/换水）。⚠️ 这张白名单跟 health 那张一样是硬门，漏一个键就静默丢数据。
    //   ⏪ 便便曾短暂做成"按天计次"，当天推翻改成记录制（health.poops）：计次假设人天天记，
    //      而真实行为是只有不对劲才记。见 lib/pet-profile.js cleanDaily 的同批注释。
    daily: { food: map(dy.food), water: map(dy.water) },
    // 基础资料(生日/性别/绝育/品种/芯片号/物种/毛色)：档案唯一填写处(CONTENT_AI_SYSTEM_SPEC §5)。
    //   birthday/sex/sterilized/chipId 走后端 flat profile 与主页共用；breed/species/color=pets 顶层列的
    //   本地镜像(petdata 推送时走 updatePet 顶层字段、不进 profile)。
    //   ⚠️ species/color 是 2026-07-29 从主页「TA 是谁」半屏搬来的——白名单漏了这两个字段会导致
    //      每次读写都被这里静默丢掉(踩过 breed 的同款坑，这次照单加上)。
    basic: (function () { const b = d.basic || {}; return { birthday: b.birthday || '', sex: b.sex || '', sterilized: b.sterilized || '', breed: b.breed || '', chipId: b.chipId || '', species: b.species || '', color: b.color || '' }; })(),
    // 走失模式 + 身份牌联系能力，都存 profile.lost（后端 api/pet/public 门控）：
    //   on/until = 走失加强广播（对所有拿到链接的人公开，until 到点失效，空=一直开着）；
    //   tagCall  = 常态（只有拿着实体牌扫码的人能一键拨通，页面不显号码）——默认 true，见 lib/pet-profile.js cleanLost。
    // ⚠️ 这份白名单必须跟后端 cleanLost 逐字段对齐：少一个键，用户刚设的那项下次读回来就被整份覆盖掉、零报错。
    lost: (function () { const l = d.lost || {}; return { on: !!l.on, phone: l.phone || '', wechat: l.wechat || '', note: l.note || '', until: l.until || '', tagCall: l.tagCall !== false }; })(),
    dirty: !!d.dirty,
    basicDirty: !!d.basicDirty, // 档案编辑器保存过、还没推成功 → petdata 推送时才携带档案字段(防回滚别处改的品种)
    // ── 同步标记（2026-09-19 · M-DATA-OVERWRITE，用法见 utils/pet-records.js 抬头）──
    //   ⚠️ 这三个也在白名单里，漏一个就会被这里静默丢掉：丢了 hydratedAt＝永远「没和服务器对过」、一笔都推不上去；
    //      丢了 touched＝不知道改过哪块、只能当老数据按条目合并；丢了 delIds＝删掉的记录合并时又被服务器那份带回来。
    //   hydratedAt = 这份本机资料上一次和服务器那份合并的时刻（退出登录 / 清缓存把整份删掉时它跟着没了）；
    //   touched    = 还没推上去的改动落在哪几块：{'health.vaccines':1, 'expenses':1, 'basic.sterilized':1, ...}；
    //   delIds     = 还没推上去的删除（条目 id），合并服务器那份时别让它们复活。
    hydratedAt: Number(d.hydratedAt) || 0,
    touched: (function () {
      const t = d.touched; const o = {};
      if (t && typeof t === 'object' && !Array.isArray(t)) Object.keys(t).forEach((k) => { if (t[k]) o[k] = 1; });
      return o;
    })(),
    delIds: (Array.isArray(d.delIds) ? d.delIds : []).filter((x) => typeof x === 'string' && x).slice(-200),
    // ── 健康记录按条写（2026-09-30 · 家人一起养第二期 2a · 用法见 utils/pet-records.js pushToServer）──
    //   ⚠️ 同样是硬门，漏一个就静默丢：丢了 upIds＝不知道改了哪几条、只能退回整份写（不丢数据，但多人时会互相吞）。
    //   upIds     = 还没推上去的新增 / 改过的健康记录：{ weights: [id, …], vaccines: [id, …] }
    //   delHealth = 还没推上去的健康记录删除（id）
    //   noIdKinds = 服务器那份里还有「没编号的老记录」的那几类：这几类先整份写一次（写完就都有编号了），再改按条写
    upIds: (function () {
      const u = d.upIds; const o = {};
      if (u && typeof u === 'object' && !Array.isArray(u)) Object.keys(u).forEach((k) => { if (Array.isArray(u[k])) o[k] = u[k].filter((x) => typeof x === 'string' && x).slice(-200); });
      return o;
    })(),
    delHealth: (Array.isArray(d.delHealth) ? d.delHealth : []).filter((x) => typeof x === 'string' && x).slice(-200),
    noIdKinds: (Array.isArray(d.noIdKinds) ? d.noIdKinds : []).filter((x) => typeof x === 'string' && x),
  };
}
// 服务器 health 快照 ＋ 本地 health → 合并：服务器**根本没有这个键**时，保留本地那一份。
//      后端 lib/pet-profile.js cleanHealth 是硬白名单，前端 2026-07-30 新加的 cares/symptoms
//      它不认识 → 推上去被丢掉，下次进档案页服务器那份 health 整块覆盖本地 → 刚记的护理/不舒服
//      当场消失，且没有任何报错。后端已补齐这两类，但**小程序包和后端各自部署、包永远可能比后端新**，
//      所以这道合并才是结构性防线：以后再加新记录类型，最坏也只是"暂时同步不上去"，绝不会在本地被抹掉。
//   语义：服务器带了这个键(哪怕是空数组=用户在别的设备上删光了)以服务器为准；没带＝它不认识，本地留着。
function mergeServerHealth(localHealth, serverHealth) {
  const local = (localHealth && typeof localHealth === 'object' && !Array.isArray(localHealth)) ? localHealth : {};
  if (!serverHealth || typeof serverHealth !== 'object' || Array.isArray(serverHealth)) return local;
  const out = Object.assign({}, local);
  Object.keys(serverHealth).forEach((k) => { if (serverHealth[k] !== undefined) out[k] = serverHealth[k]; });
  return out;
}

function _allPetData() { try { return wx.getStorageSync(PETDATA_KEY) || {}; } catch (e) { return {}; } }
function getPetData(petId) { return _normPetData((petId && _allPetData()[petId]) || null); }
function setPetData(petId, data) {
  const norm = _normPetData(data);
  if (!petId) return norm;
  const m = _allPetData();
  m[petId] = norm;
  try { wx.setStorageSync(PETDATA_KEY, m); } catch (e) {}
  return norm;
}

// 首页工作台布局（T-HOME 刀3，2026-07-29）：{petId: [type,...]} 纯本地、不上后端——
//   工具块摆法只是「我常用哪几样」的个人偏好，跟主页装修(homeLayout，后端会存、朋友能看到)
//   性质完全不同，见执行计划「三个现成的地方一个都不能用」——刻意不复用 pets.homeLayout/
//   petData/pets.profile 任何一个，新起本地 key。
const BENCH_LAYOUT_KEY = 'mm_bench_layout';
function getBenchLayout(petId) {
  try { const m = wx.getStorageSync(BENCH_LAYOUT_KEY) || {}; const v = petId && m[petId]; return Array.isArray(v) ? v : null; } catch (e) { return null; }
}
function setBenchLayout(petId, types) {
  if (!petId) return;
  try {
    const m = wx.getStorageSync(BENCH_LAYOUT_KEY) || {};
    m[petId] = Array.isArray(types) ? types : [];
    wx.setStorageSync(BENCH_LAYOUT_KEY, m);
  } catch (e) {}
}

// 工作台「删过的类型」永久名单（T-HOME 刀3）：{petId: {type: true}}。删了不会再自动上台
//   （刀4 的自动上台逻辑读这份名单跳过），但仍能随时手动加回来——名单只挡"自动"，不挡"手动"。
const BENCH_REMOVED_KEY = 'mm_bench_removed';
function getBenchRemoved(petId) {
  try { const m = wx.getStorageSync(BENCH_REMOVED_KEY) || {}; return (petId && m[petId]) || {}; } catch (e) { return {}; }
}
function markBenchRemoved(petId, type) {
  if (!petId || !type) return;
  try {
    const m = wx.getStorageSync(BENCH_REMOVED_KEY) || {};
    m[petId] = m[petId] || {};
    m[petId][type] = true;
    wx.setStorageSync(BENCH_REMOVED_KEY, m);
  } catch (e) {}
}

// 工作台建议曝光记录（T-HOME 刀4）：{petId: {seen:{type:count}, intro:{type:firstShownTs}}}。
//   seen 累到 3 就永久撤下那个类型的建议(不进 mm_bench_removed——那是"用户明确删过"，
//   建议被无视是"用户没兴趣"，两件事不一样，见 bench-blocks.js pickSuggestion)；
//   intro 记每个类型第一次被建议的时间，配合 72h 引入间隔判断"要不要换一个新的建议"。
const BENCH_SUGG_KEY = 'mm_bench_sugg';
function _benchSugg(petId) {
  try { const m = wx.getStorageSync(BENCH_SUGG_KEY) || {}; return (petId && m[petId]) || { seen: {}, intro: {} }; } catch (e) { return { seen: {}, intro: {} }; }
}
function getBenchSuggState(petId) { return _benchSugg(petId); }
function bumpBenchSuggSeen(petId, type) {
  if (!petId || !type) return;
  try {
    const m = wx.getStorageSync(BENCH_SUGG_KEY) || {};
    const s = m[petId] || { seen: {}, intro: {} };
    s.seen = s.seen || {}; s.intro = s.intro || {};
    s.seen[type] = (s.seen[type] || 0) + 1;
    if (!s.intro[type]) s.intro[type] = Date.now();
    m[petId] = s;
    wx.setStorageSync(BENCH_SUGG_KEY, m);
  } catch (e) {}
}

module.exports = {
  getCart, saveCart, addToCart, setQty, removeAt, clearCart, cartCount, cartTotalFen,
  getOrders, addOrder,
  getMyPet, setMyPet, setMyPetLite, setMyPetVideo, getActivePetId, setActivePetId, logout,
  listRecentEncounters, recordRecentEncounter,
  getBoarding, setBoarding, legacyBoarding, dropLegacyBoarding,
  getOwner, setOwner,
  getAddress, setAddress,
  getMockup, setMockup,
  getLogs, addLog, updateLog, setLogs, delLog, markLogDeleted, getDeletedLogIds, resyncPendingLogs,
  getPetData, setPetData, mergeServerHealth,
  getBenchLayout, setBenchLayout, getBenchRemoved, markBenchRemoved,
  getBenchSuggState, bumpBenchSuggSeen,
};
