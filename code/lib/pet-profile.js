// lib/pet-profile.js —— 宠物私域资料 profile 的清洗（唯一事实来源）。
//
// 为什么单独一个文件：api/pets/index.js(创建) 与 api/pets/[petId].js(PATCH) 都要清洗 profile，
//   此前两处各写一份 PROFILE_LIMITS/cleanProfile，极易漂移（P2 已踩过「给 pets 加列多处透传要同步」的坑）。
//   收口到这里 → 加字段只改一处、两个入口自动一致。
//
// profile 结构（存 pets.profile JSONB，无需新增列；公开名片接口显式剔除 profile，保持私域）：
//   ① 扁平字段（P2 照护/寄养卡）：sex/birthday/weight/sterilized/vaccine/allergies/medication/food/toilet/fears/comfort/ownerPhone/vet
//   ② 嵌套（执行端 B「养宠数据·实用记录版」2026-07-01）：
//      health: { vaccines[], deworming[], cares[], symptoms[], medications[], weights[], allergies, history, vetName, vetPhone, sterilized }
//        - vaccines / deworming / cares 每条 { id, name, date, next, note }（next=下次到期日，供 App 内到期红点/高亮）
//          · cares=洗澡/剪指甲/体检这类周期护理（前端 2026-07-30 加，后端 2026-08-09 补齐，见下方 cleanHealth 注释）
//        - symptoms 每条 { id, tags[], date, note }（「TA 今天不太对劲」的现象记录，只记现象不做任何判断）
//        - poops 每条 { id, date, shape, flags[], photos[], none, note }（便便记录；photos=私域 COS key）
//        - medications 每条 { id, name, dosage, cycle, note }
//        - weights 每条 { id, value, date }（只留历史记录，前端不画成长曲线）
//      expenses: [{ id, amountFen, category, date, note }]   // 轻记账，金额一律「分」整数
//      walks:    [{ id, durationMin, distanceKm, date, note }] // 手动记一次遛宠（GPS/地图是执行端 C）
//      daily:    { food: { 'YYYY-MM-DD': int }, water: { 'YYYY-MM-DD': int } } // 今日快记：饮食/饮水按天计次
//      lost:     { on: bool, phone, wechat, note } // 走失模式：主人手动开，开了才在【公开名片】暴露联系方式(见 api/pet/public.js)；默认关
//      boarding: 寄养交接卡快照(主人 App 组好的照护内容，供 api/pet/boarding 给寄养人看的独立交接页读)。只含照护展示，不含私密 expenses/walks/daily/lost。
//      🔴 对外公开的除了它，只有「怎么跟 TA 相处」那五行（along + boarding.habit + 怕什么那一段，按开关，见 lib/pet-along.js publicAlong）。
//
//    连续打卡天数/积分/排行榜。**真实宠物的健康数据记录**（体重曲线、饮食/饮水计次、遛宠距离/时长、开销）
//    是正当的实用记录、可以做，也应做好（像宠物版健康 App）。这里只做「记录 + 趋势展示」，不做打卡奖励/连胜/排名。

import { cleanSkills } from './pet-skills.js';
import { cleanAlong } from './pet-along.js';

const FLAT_LIMITS = {
  sex: 12,
  birthday: 20,
  weight: 20,
  sterilized: 20,
  vaccine: 80,
  allergies: 120,
  medication: 120,
  food: 160,
  toilet: 160,
  fears: 120,
  comfort: 120,
  ownerPhone: 40,
  vet: 100,
  chipId: 40, // 芯片号(Pet Identity 数据预留 EXEC_BRIEF_B §5)：选填、身份级、与生日/性别同级 flat
};

const MAX_HEALTH_ITEMS = 120; // 每类健康记录条数上限（疫苗/驱虫/用药/体重），防无界 JSONB
const MAX_LEDGER_ITEMS = 500; // 开销/遛宠条数上限

function str(v, n) {
  return String(v == null ? '' : v).trim().slice(0, n);
}

// 记录 id：前端生成的稳定短串（用于编辑/删除定位）；非法则丢弃（前端会兜底重生成）。
function toId(v) {
  const s = str(v, 40);
  return /^[A-Za-z0-9_-]{1,40}$/.test(s) ? s : '';
}

// 日期：只接受 YYYY-MM-DD，其余一律清空（到期计算/展示都按此格式）。
function toDate(v) {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

// 金额：分（整数、非负、封顶 1 亿分＝100 万元，防溢出/异常刷）。
function toFen(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, 100000000);
}

// 通用非负数（保留两位小数），封顶防异常。
function toNum(v, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.round(n * 100) / 100, max);
}

function cleanList(arr, fn, cap) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, cap).map(fn).filter(Boolean);
}

// Pet Identity 数据预留（EXEC_BRIEF_B §5 · 2026-07-04）：健康记录每条可带来源标签
//   { source:'user'|'hospital'|'ai', verified:bool, updatedAt:'YYYY-MM-DD' }。用户填默认 source:'user'；
//   未来若有外部权威源可写同一字段并 verified:true 盖标，无需改结构。缺省不补、老数据没有也不崩。
const RECORD_SOURCES = ['user', 'hospital', 'ai'];
function withMeta(out, r) {
  const source = str(r.source, 12);
  if (RECORD_SOURCES.indexOf(source) >= 0) out.source = source;
  if (typeof r.verified === 'boolean') out.verified = r.verified;
  const up = toDate(r.updatedAt);
  if (up) out.updatedAt = up;
  return out;
}

// 「多久一次」（天）：非负整数、封顶 3650（十年）；0 / 非法＝不写这个键。
function toCycleDays(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, 3650);
}

// 疫苗 / 驱虫 / 护理：同结构 { id, name, date, next, note, cycleDays? (+source/verified/updatedAt) }
//   cycleDays（2026-09-19 · petdata-2）：主人自己写的护理点的「每周 / 每月」存在这里。以前这里没收，
//   同步一轮就被丢掉 → 首页「已经做了」算不出下次日期（pet.js cycleDaysFor 先看这个键），自定义护理办完一次提醒就断了。
function cleanDated(r) {
  if (!r || typeof r !== 'object') return null;
  const name = str(r.name, 60);
  const date = toDate(r.date);
  const next = toDate(r.next);
  const note = str(r.note, 120);
  if (!name && !date && !next && !note) return null;
  const out = { name, date, next, note };
  const cycleDays = toCycleDays(r.cycleDays);
  if (cycleDays) out.cycleDays = cycleDays;
  const id = toId(r.id);
  if (id) out.id = id;
  return withMeta(out, r);
}

// 不舒服记录 { id, tags[], date, note }（「TA 今天不太对劲」2026-07-30）：只存现象+日期，
//   上限对齐前端 formToRecord：最多 12 个标签、补充说明 200 字。
function cleanSymptom(r) {
  if (!r || typeof r !== 'object') return null;
  const tags = (Array.isArray(r.tags) ? r.tags : []).map((t) => str(t, 20)).filter(Boolean).slice(0, 12);
  const date = toDate(r.date);
  const note = str(r.note, 200);
  if (!tags.length && !note) return null;
  const out = { tags, date, note };
  const id = toId(r.id);
  if (id) out.id = id;
  return withMeta(out, r);
}

//   为什么长这样（依据，别照"感觉"改）：兽医问诊固定问四件事——**拉了多久 / 拉了几次 /
//   什么颜色有没有血 / 带样本，实在不行至少一张清楚的照片**（petMD、VCA、Small Door 一致）。
//     · photos → 那张"至少一张清楚的照片"，是这条记录的主角
//     · shape  → Purina 粪便评分（宠物医院在用的 7 分制）压成用户会说的 5 档：干硬/成形/软便/糊状/拉稀
//     · flags  → 中文兽医科普里的危险信号：带血/发黑（柏油便）/偏黄（蠕动快）/灰白（胆道）/粘液/有虫/没消化
//     · none   → 「今天没拉」，猫便秘的线索（正常的日子没人会记，所以它只在主人担心时才被点）
//   ⚠️ **次数和持续天数不存**：一条记录=一次排便 → 当天几条就是"拉了几次"、连着几天有记录就是
//      "拉了多久"。让用户去数、或者我们去存一个会过期的计数，都是自找不一致。
//   ⚠️ photos 存的是**私域 COS key**（pets/<petId>/private/…），不是公网直链——它绝不该出现在
//      名片或广场。要显示时用 /api/media/sign 现换短时链接（见那个文件抬头）。
const MAX_POOP_PHOTOS = 3;
function cleanPoop(r) {
  if (!r || typeof r !== 'object') return null;
  const date = toDate(r.date);
  const shape = str(r.shape, 12);
  const none = !!r.none;
  const flags = (Array.isArray(r.flags) ? r.flags : []).map((t) => str(t, 12)).filter(Boolean).slice(0, 8);
  // 照片：私域 key 或 http 直链都收（历史数据可能是后者），最多 3 张
  const photos = (Array.isArray(r.photos) ? r.photos : [])
    .map((p) => str(p, 300))
    .filter((p) => /^https?:\/\//i.test(p) || /^pets\/[^/]+\//.test(p))
    .slice(0, MAX_POOP_PHOTOS);
  const note = str(r.note, 200);
  // 一条什么都没有的记录不留（日期有默认值，不能当"填过内容"）
  if (!shape && !none && !flags.length && !photos.length && !note) return null;
  const out = { date, shape, flags, photos, note };
  if (none) out.none = true;
  const id = toId(r.id);
  if (id) out.id = id;
  return withMeta(out, r);
}

// 用药 { id, name, dosage, cycle, note }
function cleanMed(r) {
  if (!r || typeof r !== 'object') return null;
  const name = str(r.name, 60);
  const dosage = str(r.dosage, 60);
  const cycle = str(r.cycle, 60);
  const note = str(r.note, 120);
  if (!name && !dosage && !cycle && !note) return null;
  const out = { name, dosage, cycle, note };
  const id = toId(r.id);
  if (id) out.id = id;
  return withMeta(out, r);
}

// 体重 { id, value, unit?, date }（保留记录不画曲线）
//   unit（2026-09-19 · petdata-2）：仓鼠 / 鸟 / 爬宠 / 龟 / 鱼 / 豚鼠 / 龙猫按「克」记，前端写 unit:'g'。
//   以前这里不收 unit、还一律按公斤封顶 500 → 45 克读回来成了「45 kg」，900 克被截成「500 kg」。
//   只收 'g' / 'kg'，别的值不写；没有 unit 的老记录照旧按公斤（前端 weightUnitOf 缺省也是 kg）。
//   封顶按单位分：公斤 500、克 20000（前端滚轮最大 1999 克，留余量）。
const WEIGHT_MAX = { kg: 500, g: 20000 };
function cleanWeight(r) {
  if (!r || typeof r !== 'object') return null;
  const unit = (r.unit === 'g' || r.unit === 'kg') ? r.unit : '';
  const value = toNum(r.value, WEIGHT_MAX[unit || 'kg']);
  const date = toDate(r.date);
  if (!value && !date) return null;
  const out = { value, date };
  if (unit) out.unit = unit;
  const id = toId(r.id);
  if (id) out.id = id;
  return withMeta(out, r);
}

// 开销 { id, amountFen, category, date, note }
function cleanExpense(r) {
  if (!r || typeof r !== 'object') return null;
  const amountFen = toFen(r.amountFen);
  const category = str(r.category, 20);
  const date = toDate(r.date);
  const note = str(r.note, 120);
  if (!amountFen && !note && !category) return null;
  const out = { amountFen, category, date, note };
  const id = toId(r.id);
  if (id) out.id = id;
  return out;
}

// 遛宠 { id, durationMin, distanceKm, date, note }
function cleanWalk(r) {
  if (!r || typeof r !== 'object') return null;
  const durationMin = Math.min(Math.round(toNum(r.durationMin, 1440)), 1440); // 分钟，封顶一天
  const distanceKm = toNum(r.distanceKm, 200); // 公里，选填
  const date = toDate(r.date);
  const note = str(r.note, 120);
  if (!durationMin && !distanceKm && !note) return null;
  const out = { durationMin, distanceKm, date, note };
  const id = toId(r.id);
  if (id) out.id = id;
  return out;
}

// 今日快记：按天计次的饮食/饮水。{ food: {'YYYY-MM-DD': int}, water: {...} }
// 只留合法日期键 + 非负小整数（封顶 99/天，防异常）；每类最多留最近 400 天，防无界。
const MAX_DAILY_DAYS = 400;
function cleanCountMap(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
  const out = {};
  const keys = Object.keys(m).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().slice(-MAX_DAILY_DAYS);
  keys.forEach((k) => {
    let n = Math.round(Number(m[k]));
    if (!Number.isFinite(n) || n < 0) n = 0;
    out[k] = Math.min(n, 99);
  });
  return out;
}
// ⚠️ 跟 cleanHealth 同一条铁律：**这里没列出的键会被静默丢掉**，而前端读回来是整份 daily 覆盖
//   本地 → 用户刚点的那几下当场消失、零报错（2026-08-09 cares/symptoms 就是这么丢了十天）。
//   加一类「按天计次」的记录必须同时改：① store.js _normPetData 的 daily ② 本函数 ③ 前端块。
function cleanDaily(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  // ⏪ poop 计次已撤（2026-08-09 当天推翻）：计次是"打卡思维"，假设人每天都会记；
  //   改成记录制 health.poops（一条=一次，带照片和性状），次数由"当天几条"自然得出。
  return { food: cleanCountMap(d.food), water: cleanCountMap(d.water) };
}

// 走失模式 + 身份牌联系能力。两件事都放这一份里，因为它们回答的是同一个问题：**外人能不能联系上主人**。
//   · on/until  = 走失【加强广播】：对任何拿到主页链接的人公开电话/微信/留言。until 到点即失效（空=一直开着）。
//   · tagCall   = 平时的【常态】：只有手里真拿着实体牌扫码的人能一键拨通，页面不显示号码，分享链接拿不到。
//   「必须先手动开走失」等于把最该有用的时刻做成死路。老数据没有这个键 → 按 true 走，正是想要的常态。
//   关掉的入口在 petdata「TA 的牌子」面板，明确写着后果。
// ⚠️ 跟 cleanHealth 同一条铁律：这里没列出的键 PATCH 时会被静默丢掉。加字段必须同时改
//   miniprogram/utils/store.js 的 _normPetData lost 白名单，否则前端读回来整份覆盖 = 用户刚设的当场消失。
function cleanLost(l) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
  return {
    on: !!l.on,
    phone: str(l.phone, 40),
    wechat: str(l.wechat, 40),
    note: str(l.note, 200),
    until: str(l.until, 40),
    tagCall: l.tagCall !== false,
  };
}

// 2026-09-15 PATCH 合并 lost（EXECUTION_BOARD 身份牌那条 P2「老版本小程序会把两个新设置悄悄翻回默认」）：
//   1.2.1 之前的小程序不认识 tagCall / until，每存一条记录都把手上那份 lost（只有 on/phone/wechat/note）整份推上来；
//   cleanLost 按缺省补 tagCall=true、until=''，profile 又是顶层浅合并、整块替换 lost ——
//   主人在新版关掉的扫牌拨号会被重新打开，设了 24/72 小时的走丢变成一直开着（两处都往「多公开」的方向错）。
//   · tagCall：请求里没带这个键 → 沿用库里的（新版前端 store._normPetData 永远带上它，所以只影响老版本）。
//   · until：请求里没带、且 on 和库里一样（老版本只是顺手整份推回来，没动走丢）→ 沿用库里的；
//     on 变了＝老版本自己开 / 关了走丢——它只会「一直开着」，时限清空，不捡回上一次的旧时限。
//   cleanLost 本身不改：建宠物等别处照旧按默认补。用例：scripts/test-security-pet-contact.mjs 末段。
export function mergeLostForPatch(cleaned, raw, old) {
  if (!cleaned || !raw || typeof raw !== 'object' || Array.isArray(raw)) return cleaned;
  if (!old || typeof old !== 'object' || Array.isArray(old)) return cleaned;
  const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
  const out = Object.assign({}, cleaned);
  if (!has('tagCall')) out.tagCall = old.tagCall !== false;
  if (!has('until') && out.on === !!old.on) out.until = str(old.until, 40);
  return out;
}

// 寄养交接卡快照：主人 App 组好的照护展示内容 → 供寄养人看的独立交接页(api/pet/boarding)读。
//   只存照护展示字段，不碰私密的 expenses/walks/daily/lost/健康明细。owner=主人当时的联系方式快照。
function cleanBoarding(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const o = (b.owner && typeof b.owner === 'object' && !Array.isArray(b.owner)) ? b.owner : {};
  return {
    basicsLine: s(b.basicsLine, 200), careLine: s(b.careLine, 600),
    feeding: s(b.feeding, 200), forbidden: s(b.forbidden, 200), toilet: s(b.toilet, 200),
    cautions: s(b.cautions, 300), habit: s(b.habit, 300), feedWhat: s(b.feedWhat, 120),
    returnDate: /^\d{4}-\d{2}-\d{2}$/.test(s(b.returnDate, 10)) ? s(b.returnDate, 10) : '',
    // 选了「不带」就连近况原文也不存（care-4）：朋友那边的卡、复制出去的字都不会再有这段，不靠前端自觉。
    note: s(b.note, 300), recap: b.recapOff === true ? '' : s(b.recap, 600),
    owner: { phone: s(o.phone, 40), wechat: s(o.wechat, 40), backup: s(o.backup, 60), emergencyVet: s(o.emergencyVet, 80), canTreat: !!o.canTreat },
    // 2026-09-19 care-4：主人选了「AI 近况不带上照护卡」要存在这里——以前只记在那台手机上，换手机 / 清缓存 / 退出登录后
    //   开关回到「带」，一加载就把近况（拿私密日记写的）重新写回朋友手里的卡。
    //   只收真的布尔值；没传就不带这个键（老版本小程序不传＝「不知道」，新前端会按 recap 空不空去推断，别替它写成 false）。
    ...(typeof b.recapOff === 'boolean' ? { recapOff: b.recapOff } : {}),
  };
}

// ⚠️⚠️ 这份键名清单是【硬白名单】：health 里没在这儿列出来的键，PATCH 时会被静默丢掉，
//   而前端下次读回来是整份 health 覆盖本地 → **用户刚记的那类记录当场消失，什么错都不报**。
//   2026-08-09 实锤：前端 2026-07-30 加的 cares(洗澡·护理) / symptoms(不舒服) 后端一直没加，
//   ① miniprogram/utils/store.js _normPetData 的 health 白名单
//   ② 本函数（后端白名单 + 对应 cleanXxx）
//   ③ lib/pet-transfer.js transferProfile 的健康键清单（宠物转接时别把这类记录落下）
function cleanHealth(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return null;
  return {
    vaccines: cleanList(h.vaccines, cleanDated, MAX_HEALTH_ITEMS),
    deworming: cleanList(h.deworming, cleanDated, MAX_HEALTH_ITEMS),
    // cares=洗澡/剪指甲/体检这类周期护理：字段形状跟疫苗/驱虫完全一样(名称+日期+下次提醒+备注)，共用 cleanDated
    cares: cleanList(h.cares, cleanDated, MAX_HEALTH_ITEMS),
    symptoms: cleanList(h.symptoms, cleanSymptom, MAX_HEALTH_ITEMS),
    poops: cleanList(h.poops, cleanPoop, MAX_HEALTH_ITEMS),
    medications: cleanList(h.medications, cleanMed, MAX_HEALTH_ITEMS),
    weights: cleanList(h.weights, cleanWeight, MAX_HEALTH_ITEMS),
    allergies: str(h.allergies, 300),
    history: str(h.history, 800),
    vetName: str(h.vetName, 100),
    vetPhone: str(h.vetPhone, 40),
    sterilized: str(h.sterilized, 20),
  };
}

// ── 健康记录按条写（2026-09-30 · 家人一起养第二期 2a · CARE_SHARING_PLAN §10.2）──────────────────
//   以前只有整份 PATCH profile.health（顶层浅合并＝整块替换）：同一个人两台手机先后记，后记的把先记的整块吞掉；
//   多人一起记会更糟。lib/pet-health-ops.js 用这几个导出按条增 / 改 / 删，每一下是一条 UPDATE 原地改 jsonb。
//   条目的清洗规则和整份写完全同一套（下面这张表对着 cleanHealth），别另起一份。
const HEALTH_ITEM_CLEANERS = {
  vaccines: cleanDated, deworming: cleanDated, cares: cleanDated,
  symptoms: cleanSymptom, poops: cleanPoop, medications: cleanMed, weights: cleanWeight,
};
export const HEALTH_LIST_KINDS = Object.keys(HEALTH_ITEM_CLEANERS);
export const HEALTH_TEXT_FIELDS = { allergies: 300, history: 800, vetName: 100, vetPhone: 40, sterilized: 20 };
export const HEALTH_MAX_ITEMS = MAX_HEALTH_ITEMS;
// 一条记录按它那一类的规矩洗；没有 id 或洗完是空的 → null（按条写必须有 id，不然没法改和删）
export function cleanHealthEntry(kind, r) {
  const fn = HEALTH_ITEM_CLEANERS[kind];
  if (!fn) return null;
  const out = fn(r);
  return out && out.id ? out : null;
}
export function cleanHealthText(field, v) {
  const n = HEALTH_TEXT_FIELDS[field];
  return n ? str(v, n) : null;
}
// 整份写（老版本小程序、以及新版遇到老后台时的退路）进来的条目：「谁记的」(by) 一律按库里同一条的来，
//   库里没有这条就不带——前端传来的 by 不认（否则谁都能把一条记录说成是别人记的）。
export function carryHealthBy(cleaned, old) {
  if (!cleaned || typeof cleaned !== 'object') return cleaned;
  const prev = (old && typeof old === 'object') ? old : {};
  HEALTH_LIST_KINDS.forEach((k) => {
    if (!Array.isArray(cleaned[k])) return;
    const byId = {};
    (Array.isArray(prev[k]) ? prev[k] : []).forEach((e) => { if (e && e.id && e.by && typeof e.by === 'object') byId[e.id] = e.by; });
    cleaned[k] = cleaned[k].map((e) => {
      const x = Object.assign({}, e); delete x.by;
      if (x.id && byId[x.id]) x.by = byId[x.id];
      return x;
    });
  });
  return cleaned;
}

// 清洗整个 profile。非法输入返回 null（调用方据此决定「不写 profile」）。
// 只透传认得的键（扁平白名单 + health/expenses/walks），未知键一律丢弃。
export function cleanProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  Object.keys(FLAT_LIMITS).forEach((k) => {
    if (Object.prototype.hasOwnProperty.call(input, k)) out[k] = str(input[k], FLAT_LIMITS[k]);
  });
  if (Object.prototype.hasOwnProperty.call(input, 'health')) {
    const h = cleanHealth(input.health);
    if (h) out.health = h;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'expenses')) {
    out.expenses = cleanList(input.expenses, cleanExpense, MAX_LEDGER_ITEMS);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'walks')) {
    out.walks = cleanList(input.walks, cleanWalk, MAX_LEDGER_ITEMS);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'daily')) {
    const dy = cleanDaily(input.daily);
    if (dy) out.daily = dy;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'lost')) {
    const lo = cleanLost(input.lost);
    if (lo) out.lost = lo;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'boarding')) {
    const bo = cleanBoarding(input.boarding);
    if (bo) out.boarding = bo;
  }
  // 会的本领：只收清单里的词、最多 3 样；传空数组＝清空。profile 是顶层浅合并，skills 整组替换。
  if (Object.prototype.hasOwnProperty.call(input, 'skills')) out.skills = cleanSkills(input.skills);
  // 「怎么跟 TA 相处」主人写的「初次见面 / 最爱」+ 五行各自的「朋友也能看到」开关（2026-09-23，lib/pet-along.js）。
  //   整个 along 键替换：前端每次送完整一份。对外只经 publicAlong，关掉的行不出后台。
  if (Object.prototype.hasOwnProperty.call(input, 'along')) {
    const al = cleanAlong(input.along);
    if (al) out.along = al;
  }
  // 空预留位（EXEC_BRIEF_B §5）：externalRefs=未来外部系统标识位、consents=未来单独授权位。
  //   现在不建任何 UI、只留字段位；只收浅层小映射(≤20键、键≤24字、值=原始布尔/数字或≤120字符串)。
  if (Object.prototype.hasOwnProperty.call(input, 'externalRefs')) {
    const m = cleanRefMap(input.externalRefs);
    if (m) out.externalRefs = m;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'consents')) {
    const m = cleanRefMap(input.consents);
    if (m) out.consents = m;
  }
  return out;
}

function cleanRefMap(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const out = {};
  Object.keys(m).slice(0, 20).forEach((k) => {
    const key = str(k, 24);
    if (!key) return;
    const v = m[k];
    out[key] = (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) ? v : str(v, 120);
  });
  return out;
}

// ── 2026-09-19 · M-LOST-SYNC：走丢关着时，电话 / 微信 / 留言不对外，不必送内容检查 ─────────────────
//   以前每次 PATCH 都把这三样送 msgSecCheck：检测服务一出错（failClosed）整次保存就 422——
//   主人点「TA 回来了」反而关不上，号码一直挂在主页上（往「多公开」的方向错）。
//   对外的口子只有 api/pet/public.js → lib/pet-contact.js 这一条：
//     · 走丢开着：电话 / 微信 / 留言对任何拿到链接的人公开 → 照旧三样都检；
//     · 走丢关着：只剩扫牌拨号可能用到电话（主人信息里没号码时才退回 lost.phone，只喂给拨号）。
//       纯号码（数字、空格、+、-、括号）写不进违规内容，不检；夹了别的字的照旧检。扫牌拨号关了就一样都不检。
//       电话和库里一样、库里那份当时就在对外状态（走丢开着或扫牌拨号开着——存的时候就检过）→ 不再检：
//       「TA 回来了」只改开关不改电话，这样电话里夹了字的人关走丢也不会被检测服务出错卡住（2026-09-19 复核补）。
//   调用方要传【最后落库的那份】lost（lib/profile-guard.js 兜底 + mergeLostForPatch 之后），不是请求原样；prev＝库里现在那份。
//   关着时存下的字不会绕过检查公开出去：再打开走丢的那次请求自己带着整份 lost，开着就会检；
//   拨号关着时存下的电话，再打开拨号那次和库里的「对外状态」对不上，照样检。
const PLAIN_PHONE = /^[0-9０-９\s+＋\-－—()（）]*$/;
export function lostTextsToCheck(lost, prev) {
  const l = (lost && typeof lost === 'object' && !Array.isArray(lost)) ? lost : null;
  if (!l) return [];
  if (l.on) return [l.note, l.phone, l.wechat];
  const phone = String(l.phone || '');
  if (l.tagCall === false || PLAIN_PHONE.test(phone)) return [];
  const p = (prev && typeof prev === 'object' && !Array.isArray(prev)) ? prev : null;
  if (p && String(p.phone || '') === phone && (p.on || p.tagCall !== false)) return [];
  return [l.phone];
}
