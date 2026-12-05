// lib/routine-care.js — 「默认养护日程」：不用主人填任何东西，就有几件周期小事会到期。
//
// 【先理解这件事，再改这个文件】
//   我们原有的四种提醒**每一种都要「这只宠物身上有件事到了」**：成长要填过生日、到期要自己记过
//   疫苗驱虫、照护卡要发过卡。大多数人两样都没有 → 一条提醒也收不到（09-15 实测：扫了 28 只 +
//   55 个人，真发出去 4 条）。这个文件补的就是**那条不需要任何前置条件的线**。
//
//   🔑 名字和周期**逐条对齐小程序里那张表**（`miniprogram/utils/field-chips.js` 的 REMINDER_ITEMS）。
//      为什么必须对齐：主人哪天真的记了一笔「梳毛」，我们这条默认的就该让位给他自己的记录。
//      名字对不上 = 两套口径各提醒各的，同一件事一周被念两遍。**加新条目前先去那张表里找同名的。**
//
//   🔒 边界：只放【在家两分钟能做完、说得出为什么】的小事，不放诊断、不放药名剂量；
//      涉及异常一律「带我去看看医生」。刷牙(7天)、挤肛门腺这类刻意没放进第一版——
//      前者多数人做不到、天天念就是骚扰，后者太专业。
//
//   频率护栏不在这里，在 api/cron/send-reminders.js：一个人一周最多一条日常小事、排在所有
//   要紧事后面、只发最近 30 天来过的人。这个文件只回答「该轮到哪一件」。
//
//   ⚠️ 第一版落点＝宠物主页（1.2.3 及更早都有这页）。**这几条在小程序里暂时看不见**——
//      对话页的 maybeShowReminder 只认 kind='growth'。1.2.4 让它认 'routine' 之后再把落点改到对话页，
//      那时 topics 那两个按钮才用得上，「做完了，记一笔」也在那一版接。别提前把落点改过去。

// thing 字段 ≤20 字（微信硬上限）；line 是手机通知上那一句，body 是站内那条（宠物自己开口）。
// cycleDays 必须与小程序 REMINDER_ITEMS 同名项的 days 一致。
// priority：默认 0，只有年度体检是 1。
//   🔴 不给它抬一级就永远轮不到：挑的是「拖得最久」，而 7 天一轮的梳毛、洗碗天天在拖，
//      365 天那条的绝对天数永远追不上——一年一次的体检反而是这份单子里最值钱的一条。
const CAT_ITEMS = [
  { key: 'groom', name: '梳毛', cycleDays: 7,
    line: '该给我梳梳毛啦，顺便抱抱我',
    body: '该帮我梳梳毛啦。梳一梳能少掉点毛，我自己舔进肚子里的也少一些，顺便抱抱我。',
    topics: [{ chip: '多久梳一次', q: '你多久梳一次毛比较合适？' }, { chip: '我怕梳子', q: '你不太喜欢梳子，有什么办法让你习惯？' }] },
  { key: 'bowl', name: '洗食盆水盆', cycleDays: 7,
    line: '我的碗该洗洗啦，用热水冲一冲',
    body: '我的饭碗和水碗该洗一洗啦。用热水冲干净就行——碗边上那层滑滑的东西积着，我下巴上最容易冒小黑点。',
    topics: [{ chip: '怎么洗', q: '我的碗该怎么洗、多久洗一次？' }, { chip: '用什么碗好', q: '用什么材质的碗对我比较好？' }] },
  { key: 'nail', name: '剪指甲', cycleDays: 30,
    line: '我的指甲该剪啦，一次剪一点就行',
    body: '我的指甲该剪啦。一次剪一点点，剪到快碰到里面那截粉色的就停，我们慢慢来，不用一次剪完。',
    topics: [{ chip: '怎么剪不流血', q: '给你剪指甲怎么剪才不会剪到血线？' }, { chip: '我不肯剪', q: '你不肯让我剪指甲，有什么办法？' }] },
  { key: 'litterbox', name: '洗猫砂盆', cycleDays: 30,
    line: '猫砂盆该整个洗一次啦',
    body: '猫砂盆该整个洗一次啦。倒空了用热水冲干净、晾干再装新砂，盆子干净我才更愿意好好用它。',
    topics: [{ chip: '怎么洗', q: '猫砂盆多久彻底洗一次、怎么洗？' }, { chip: '我总在外面尿', q: '你有时候在猫砂盆外面尿，可能是什么原因？' }] },
  { key: 'ear', name: '清耳朵', cycleDays: 30,
    line: '帮我看看耳朵干不干净好吗',
    body: '帮我看看耳朵好不好？里面该是干净的浅粉色。要是有黑黑的脏东西、或者凑近有味道，就带我去看看医生。',
    topics: [{ chip: '怎么看', q: '怎么看我的耳朵是不是干净的？' }, { chip: '要不要掏', q: '需要给你掏耳朵吗？怎么清理才安全？' }] },
  { key: 'checkup', name: '体检', cycleDays: 365, priority: 1,
    line: '我该去做个体检啦，一年一次',
    body: '我该去做个体检啦。一年一次，趁我还没不舒服的时候查，才看得出变化——等看出来不对劲，常常已经不是早期了。',
    topics: [{ chip: '查什么', q: '像你这个年纪，体检该查哪些项目？' }, { chip: '多久一次', q: '你多久做一次体检比较合适？' }] },
];

const DOG_ITEMS = [
  { key: 'groom', name: '梳毛', cycleDays: 7,
    line: '该给我梳梳毛啦，顺便抱抱我',
    body: '该帮我梳梳毛啦。梳一梳能少掉点毛，也能顺手摸一摸我身上有没有小疙瘩，顺便抱抱我。',
    topics: [{ chip: '多久梳一次', q: '你多久梳一次毛比较合适？' }, { chip: '打结了怎么办', q: '你的毛打结了该怎么弄开？' }] },
  { key: 'bowl', name: '洗食盆水盆', cycleDays: 7,
    line: '我的碗该洗洗啦，用热水冲一冲',
    body: '我的饭碗和水碗该洗一洗啦。用热水冲干净就行——碗边上那层滑滑的东西积着，喝下去对我不好。',
    topics: [{ chip: '怎么洗', q: '我的碗该怎么洗、多久洗一次？' }, { chip: '水要不要天天换', q: '我的水要多久换一次？' }] },
  { key: 'nail', name: '剪指甲', cycleDays: 30,
    line: '我的指甲该剪啦，一次剪一点就行',
    body: '我的指甲该剪啦。指甲太长走路会别着脚。一次剪一点点，剪到快碰到里面那截粉色的就停。',
    topics: [{ chip: '怎么剪不流血', q: '给你剪指甲怎么剪才不会剪到血线？' }, { chip: '我不肯剪', q: '你不肯让我剪指甲，有什么办法？' }] },
  { key: 'bath', name: '洗澡', cycleDays: 30,
    line: '我该洗澡啦，洗完记得吹干',
    body: '我该洗澡啦。洗完一定要吹干，尤其是肚子和脚缝——没干透最容易起湿疹。',
    topics: [{ chip: '多久洗一次', q: '你多久洗一次澡比较合适？洗太勤有什么坏处？' }, { chip: '用什么沐浴露', q: '给你洗澡该用什么沐浴露？' }] },
  { key: 'ear', name: '清耳朵', cycleDays: 30,
    line: '帮我看看耳朵干不干净好吗',
    body: '帮我看看耳朵好不好？里面该是干净的浅粉色。要是有黑黑的脏东西、或者凑近有味道，就带我去看看医生。',
    topics: [{ chip: '怎么看', q: '怎么看我的耳朵是不是干净的？' }, { chip: '耷拉耳更要注意吗', q: '垂耳朵的狗是不是更容易得耳道炎？' }] },
  { key: 'checkup', name: '体检', cycleDays: 365, priority: 1,
    line: '我该去做个体检啦，一年一次',
    body: '我该去做个体检啦。一年一次，趁我还没不舒服的时候查，才看得出变化——等看出来不对劲，常常已经不是早期了。',
    topics: [{ chip: '查什么', q: '像你这个年纪，体检该查哪些项目？' }, { chip: '多久一次', q: '你多久做一次体检比较合适？' }] },
];

export const ROUTINE_ITEMS = { cat: CAT_ITEMS, dog: DOG_ITEMS };

// 「你还没记过疫苗驱虫」那一条（一辈子只发一次）。
//   🔴 这条其实是整份日程里价值最高的一条：疫苗驱虫到期提醒**只有主人自己记过才跑得起来**，
//      而绝大多数人从来没记过——对他们，我们那套到期提醒等于不存在。所以这一条不是拉活，
//      是**把那台机器打着火**。写法上只说好处、不说他没做（「你还没记」＝指责，一句就够毁掉语气）。
export const RECORD_PROMPT = {
  key: 'record-health',
  line: '我打过的疫苗，你帮我记一下吧',
  body: '我打过的疫苗、做过的驱虫，你帮我记一笔好不好？记上了，下次该打该做的时候，我提前几天就能喊你。',
  topics: [{ chip: '要记什么', q: '疫苗和驱虫，分别要记哪些东西？' }, { chip: '记不清了', q: '我记不清你上次打疫苗是什么时候了，怎么办？' }],
};

// 猫 / 狗 / 其它。「龙猫」含"猫"字但不是猫，必须先排掉（同 lib/reminders.pushWorthySpecies）。
export function speciesGroup(species) {
  const s = String(species || '').toLowerCase();
  if (/chinchilla|龙猫/.test(s)) return null;
  if (/cat|猫/.test(s)) return 'cat';
  if (/dog|狗|犬/.test(s)) return 'dog';
  return null;                       // 异宠第一版不做默认日程（同推送口径：只有猫狗花微信的票）
}

function ymd(d) { return String(d || '').slice(0, 10); }
function daysBetween(fromYmd, toYmd) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd(fromYmd));
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd(toYmd));
  if (!a || !b) return null;
  return Math.round((Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3])) / 86400000);
}

// 主人自己记过的同名护理里，最近的那一次是哪天（没记过返回 ''）。
//   同名以 name 精确比对——名字就是从小程序那张表里选出来的，两边一模一样才对得上。
function lastOwnRecord(pet, name) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const h = (p.health && typeof p.health === 'object') ? p.health : {};
  let best = '';
  for (const list of [h.cares, h.deworming, h.vaccines]) {
    if (!Array.isArray(list)) continue;
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      if (String(r.name || '').trim() !== name) continue;
      const d = ymd(r.date);
      if (d && d > best) best = d;
    }
  }
  return best;
}

// 主人有没有把这件「接过去」（排 bug 4-16）：同名记录里有一条是 ——
//   · 带下次日期（next）：他自己设了提醒，由「到期提醒」管；
//   · 有周期（cycleDays）但没有下次日期：他点过「不再提醒」（那个按钮只清 next）；
//   · 没有做过的日期：「上次是哪天：不记得了」存的就是这种。
//   只记了「哪天做过」、没周期没下次的普通记录不算接过去——拖够一个周期照样提醒（④ 那条老规矩，自己记过不等于永远不提）。
function ownerTookOver(pet, name) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const h = (p.health && typeof p.health === 'object') ? p.health : {};
  return [h.cares, h.deworming, h.vaccines].some((list) => Array.isArray(list)
    && list.some((r) => r && typeof r === 'object' && String(r.name || '').trim() === name
      && (ymd(r.next) || Number(r.cycleDays) > 0 || !ymd(r.date))));
}

// 这只宠物身上有没有「记过疫苗或驱虫」（有一条带日期的就算）。
export function hasHealthRecord(pet) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const h = (p.health && typeof p.health === 'object') ? p.health : {};
  for (const list of [h.vaccines, h.deworming]) {
    if (!Array.isArray(list)) continue;
    for (const r of list) if (r && typeof r === 'object' && (r.date || r.next)) return true;
  }
  return false;
}

/**
 * 今天该轮到这只宠物的哪一件小事。
 *
 * @param {object} pet      rowToPet 出来的宠物（用 species / profile.health）
 * @param {string} todayYmd 北京日期 'YYYY-MM-DD'（容器跑在 UTC，调用方换算好再传，同 dueReminders）
 * @param {object} ctx
 *   ctx.sinceYmd   这只宠物的「起算日」（建档日）——在此之前的事我们不追。
 *   ctx.lastSent   { [itemKey]: 'YYYY-MM-DD' } 我们上次【真推出去】这一条是哪天（pet_reminders 里 pushed_at 的北京日期）。
 *   ctx.sentKeys   已经推出去（有结论：wechat / no_sub）的去重键集合（用来判断 record-health 这辈子发没发过）。
 *                  🔴 2026-09-19 social-5：只算推出去的，别把「落了库但推失败」的也算进来——
 *                  那样推失败一次就顺延整整一个周期，「帮我记一笔」落过库就一辈子不再发（调用方 api/cron/send-reminders.js）。
 * @returns {null | {key,name,line,body,topics,dedupeKey,title,page,overdue}}
 *
 * 挑法：每条算「拖了多少天」＝ 今天 −（主人自己记的那次 / 我们上次推的那天 / 建档日，取最近的）− 周期。
 *   拖得最久的那条胜出；都没拖到就返回 null（**宁可今晚不发，也不硬找一件事说**）。
 *   主人自己记过 → 那条自然被推后，等他那笔记录到期时由「到期提醒」接手，不会两头念。
 */
export function pickRoutine(pet, todayYmd, ctx) {
  const c = ctx || {};
  const group = speciesGroup(pet && pet.species);
  if (!group) return null;
  const sentKeys = c.sentKeys instanceof Set ? c.sentKeys : new Set(Array.isArray(c.sentKeys) ? c.sentKeys : []);

  // ① 一辈子一次的「帮我记一笔」优先：没记过疫苗驱虫的人，我们那套到期提醒对他完全不存在。
  const promptKey = 'routine:' + RECORD_PROMPT.key;
  if (!sentKeys.has(promptKey) && !hasHealthRecord(pet)) {
    return Object.assign({}, RECORD_PROMPT, {
      name: '记一笔', dedupeKey: promptKey, title: '有件小事想麻烦你',
      page: `pages/petdata/petdata?view=hdue&petId=${encodeURIComponent((pet && pet.id) || '')}`,
      overdue: 0,
    });
  }

  // ② 周期小事：拖得最久的那件
  const lastSent = (c.lastSent && typeof c.lastSent === 'object') ? c.lastSent : {};
  const since = ymd(c.sinceYmd);
  let best = null;
  for (const item of ROUTINE_ITEMS[group]) {
    // 🔁 排 bug 4-16（2026-10-13）：主人把这件接过去了（自己设了下次日期 / 点过「不再提醒」/「不记得了」那种没做过日期的）
    //   → 交给主人自己的那条管，默认日程不再念。以前只看「有日期的那次」：不再提醒的照样每周被推一遍，主人明明说过不要了。
    if (ownerTookOver(pet, item.name)) continue;
    const marks = [since, lastSent[item.key] || '', lastOwnRecord(pet, item.name)].filter(Boolean);
    if (!marks.length) continue;                 // 连建档日都没有 → 不猜
    const from = marks.sort()[marks.length - 1]; // 最近的那个时间点
    const gone = daysBetween(from, todayYmd);
    if (gone == null) continue;
    const overdue = gone - item.cycleDays;
    if (overdue < 0) continue;
    const prio = Number(item.priority) || 0;
    // 先比优先级（只有年度体检是 1），再比拖了多久
    if (!best || prio > best.prio || (prio === best.prio && overdue > best.overdue)) {
      best = Object.assign({}, item, { overdue, prio });
    }
  }
  if (!best) return null;
  return Object.assign({}, best, {
    dedupeKey: `routine:${best.key}:${todayYmd}`,
    title: best.name,
    page: `pages/pet/pet?petId=${encodeURIComponent((pet && pet.id) || '')}`,
  });
}

export default { ROUTINE_ITEMS, RECORD_PROMPT, speciesGroup, hasHealthRecord, pickRoutine };
