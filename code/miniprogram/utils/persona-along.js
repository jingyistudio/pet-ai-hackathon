//   性格给底色、主人给细节：每一行都有这一型的默认说法；主人点开改成 TA 自己的，改过的深色、没改的浅色。
//
// 五行各存在哪（和后台 lib/pet-along.js 同一张表，填一次到处用）：
//   meet 初次见面 / love 最爱 → profile.along.meet / .love（新）
//   habit 小习惯 → profile.boarding.habit（＝照护卡「作息 · 习惯」那组）
//   fears 怕什么 → profile.boarding.cautions「怕：…」那段（＝照护卡「怕什么」那组）
//   signature 招牌动作 → pets.signatureMove（＝主页装修块「招牌动作」那一格）
//   comfort 怎么安抚 → profile.boarding.cautions「安抚：…」那段（＝照护卡「怎么安抚」那组）
//   toilet 厕所 / 遛弯 → profile.boarding.toilet（＝照护卡「厕所 / 遛弯」那组）
//      → 这两行 noDefault：没填时朋友那边整行不出、**不拿性格默认句顶上**（那是套话冒充这一只的事实）；
//        主人那边照样摆出来，写着「还没填，朋友那边不显示这一行」，点一下去填。
// 开关 profile.along.share[key]：只有 false 才算关；没存＝朋友看得到。
//   照护卡给帮忙照看的人看，不受开关管。
//
// 🔴 朋友那边拿到什么由后台说了算（api/pet/public.js → { rows, hidden }）：关掉的行后台连字都不给，前端整行不摆。
//    这里的 buildRows 只负责「怎么摆」，不负责「藏」——别把「藏」挪到前端来做。
const { getEssays } = require('./personas');
const { careGroupsFor } = require('./field-chips');

const ROWS = [
  { key: 'meet', label: '初次见面', icon: '/assets/icons/paw.svg', title: '第一次见面，TA 会', multi: true, max: 60 },
  { key: 'habit', label: '小习惯', icon: '/assets/icons/moon.svg', title: 'TA 有什么小习惯', multi: true, max: 120, care: true },
  { key: 'toilet', label: '厕所 / 遛弯', icon: '/assets/icons/litter.svg', title: 'TA 的厕所和遛弯', multi: true, max: 200, care: true, noDefault: true },
  { key: 'fears', label: '怕什么', icon: '/assets/icons/mood-sad.svg', title: 'TA 怕什么', multi: true, max: 120, care: true },
  { key: 'comfort', label: '怎么安抚', icon: '/assets/icons/heart.svg', title: 'TA 害怕时怎么安抚', multi: true, max: 120, care: true, noDefault: true },
  { key: 'love', label: '最爱', icon: '/assets/icons/star.svg', title: 'TA 最爱什么', multi: true, max: 60 },
  // 招牌动作只挑一个：它也是主页「教把戏」面板里那颗 chip 的名字（pet.js onTeachTrick），两三个拼在一起会很怪
  { key: 'signature', label: '招牌动作', icon: '/assets/icons/sparkle.svg', title: 'TA 的招牌动作', multi: false, max: 20 },
];
const KEYS = ROWS.map((r) => r.key);
function rowDef(key) { return ROWS.find((r) => r.key === key) || null; }

// ── 每一型没写过时的默认说法（初次见面 / 小习惯沿用性格报告里的两段小作文）──────────
const FEARS = {
  ENFP: '被冷落。你忙起来顾不上 TA，TA 会一趟趟蹭过来提醒你。',
  INFJ: '突然的大声响和陌生的地方，TA 需要一点时间慢慢适应。',
  ESTP: '天不怕地不怕，最怕的大概是被关在家里没得玩。',
  ISFJ: '作息被打乱。你晚回家一会儿，TA 就守在门口担心。',
  ENTP: '无聊。一成不变的日子，比什么都让 TA 难受。',
  INFP: '被凶。一句重话，TA 能难过一下午。',
  ENFJ: '家里气氛不对。你们一吵架，TA 最先紧张起来。',
  ISTP: '被硬抱、被强行亲近。给 TA 一点空间，TA 会自己过来。',
};
const LOVES = {
  ENFP: '和人待在一起，越热闹越开心。',
  INFJ: '安安静静窝在你身边，听你说话。',
  ESTP: '一切能拆、能追、能冲出去的东西。',
  ISFJ: '每天固定的那个时间，等你回家。',
  ENTP: '新玩具、新地方、新花样，越新越好。',
  INFP: '软软的小窝，和晒得到太阳的窗台。',
  ENFJ: '被夸、被摸，被一大家子围着。',
  ISTP: '一个只属于自己的角落。',
};
const SIGNS = {
  ENFP: '开心起来原地转圈圈。',
  INFJ: '远远看着你，确认你在，才安心睡着。',
  ESTP: '一个猛冲扑过来，刹不住车。',
  ISFJ: '准点趴在门口，等你回家。',
  ENTP: '歪头看你，像在琢磨下一个鬼点子。',
  INFP: '把自己团成一团，安静地发呆。',
  ENFJ: '在你脚边翻肚皮，等你夸 TA。',
  ISTP: '假装路过，顺便蹭你一下。',
};
function defaultText(type, key) {
  const t = String(type || '').toUpperCase();
  if (key === 'meet' || key === 'habit') {
    const es = getEssays(t);
    const want = key === 'meet' ? 'meet' : 'home';
    const e = es.find((x) => x.key === want);
    return e ? e.text : '';
  }
  const table = key === 'fears' ? FEARS : key === 'love' ? LOVES : key === 'signature' ? SIGNS : null;
  return (table && table[t]) || '';
}

//   sp：'all' 都能用 / 'dog' / 'cat' / 'catdog' / 'other'（猫狗以外：兔、鸟、爬宠、鱼…）
//   for：这一型最可能是这样的（排前面）
const MEET = [
  { t: '绕着你转圈', sp: 'catdog', for: 'ENFP ENTP' },
  { t: '摇着尾巴扑过来', sp: 'dog', for: 'ENFP ESTP ENFJ' },
  { t: '竖着尾巴过来蹭你', sp: 'cat', for: 'ENFP ENFJ' },
  { t: '主动凑过来求摸', sp: 'catdog', for: 'ENFJ ESTP ENFP' },
  { t: '先闻闻你的手', sp: 'catdog', for: 'ISFJ INFJ ISTP' },
  { t: '先远远看着你', sp: 'all', for: 'INFJ INFP ISTP' },
  { t: '躲到主人身后', sp: 'all', for: 'ISFJ INFP INFJ' },
  { t: '躲进床底观察', sp: 'cat', for: 'INFP INFJ' },
  { t: '盯着你的口袋', sp: 'catdog', for: 'ENTP ESTP' },
  { t: '叼玩具来找你玩', sp: 'dog', for: 'ESTP ENTP ENFP' },
  { t: '翻肚皮要你摸', sp: 'catdog', for: 'ENFJ' },
  { t: '假装没看见你', sp: 'catdog', for: 'ISTP' },
  { t: '先躲起来', sp: 'other', for: 'INFJ INFP ISFJ ISTP' },
  { t: '慢慢靠近你', sp: 'other', for: 'ISFJ INFJ' },
  { t: '好奇地盯着你看', sp: 'other', for: 'ENFP ENTP ESTP ENFJ' },
];
const LOVE = [
  { t: '和人待在一起', sp: 'all', for: 'ENFP ENFJ' },
  { t: '追球', sp: 'dog', for: 'ENFP ESTP' },
  { t: '出门散步', sp: 'dog', for: 'ENFP ESTP' },
  { t: '逗猫棒', sp: 'cat', for: 'ENFP ESTP' },
  { t: '窝在你身边', sp: 'all', for: 'INFJ ISFJ INFP' },
  { t: '被摸下巴', sp: 'catdog', for: 'ENFJ INFJ ISFJ' },
  { t: '晒太阳', sp: 'all', for: 'ISFJ INFP ISTP' },
  { t: '拆快递', sp: 'catdog', for: 'ESTP ENTP' },
  { t: '纸箱', sp: 'cat', for: 'ENTP ISTP' },
  { t: '钻袋子', sp: 'cat', for: 'ESTP ENTP' },
  { t: '鸡肉干', sp: 'dog', for: 'ENFJ ESTP' },
  { t: '猫条', sp: 'cat', for: 'ENFJ' },
  { t: '毛绒玩具', sp: 'catdog', for: 'INFP' },
  { t: '高处看风景', sp: 'cat', for: 'ISTP INFP' },
  { t: '去草地撒欢', sp: 'dog', for: 'ESTP' },
  { t: '安静的小窝', sp: 'other', for: 'INFJ INFP ISFJ ISTP' },
  { t: '被轻轻摸', sp: 'other', for: 'ENFJ ISFJ' },
  { t: '好吃的', sp: 'other', for: 'ENFP ESTP ENTP' },
];
const SIGN = [
  { t: '原地转圈圈', sp: 'catdog', for: 'ENFP ESTP' },
  { t: '摇尾巴摇到屁股扭', sp: 'dog', for: 'ENFP ENFJ' },
  { t: '歪头杀', sp: 'catdog', for: 'ENTP ENFJ' },
  { t: '翻肚皮', sp: 'catdog', for: 'ENFJ' },
  { t: '蹭你的腿', sp: 'cat', for: 'ENFP ENFJ ISTP' },
  { t: '踩奶', sp: 'cat', for: 'ISFJ INFP' },
  { t: '揣手手', sp: 'cat', for: 'INFP ISTP' },
  { t: '慢慢眨眼', sp: 'cat', for: 'INFJ' },
  { t: '把下巴搁你腿上', sp: 'dog', for: 'INFJ ISFJ' },
  { t: '叼着拖鞋跑', sp: 'dog', for: 'ESTP ENTP' },
  { t: '飞机耳', sp: 'catdog', for: 'ISTP ESTP' },
  { t: '趴在门口等你', sp: 'catdog', for: 'ISFJ INFJ' },
  { t: '伸个大懒腰', sp: 'all', for: 'ISTP INFP' },
  { t: '竖起耳朵听', sp: 'other', for: 'INFJ ISTP' },
  { t: '原地蹦一下', sp: 'other', for: 'ENFP ESTP ENTP' },
];
function spFits(sp, species) {
  const s = String(species || '').trim();
  const catdog = s === 'cat' || s === 'dog';
  if (sp === 'all') return true;
  if (sp === 'catdog') return catdog || !s; // 还不知道是什么的，按猫狗给（绝大多数）
  if (sp === 'other') return !!s && !catdog;
  return sp === s || (!s && (sp === 'dog' || sp === 'cat'));
}
function ranked(list, type, species) {
  const t = String(type || '').toUpperCase();
  const fit = list.filter((c) => spFits(c.sp, species));
  const top = fit.filter((c) => t && c.for.split(' ').indexOf(t) >= 0);
  const rest = fit.filter((c) => top.indexOf(c) < 0);
  return top.concat(rest).map((c) => c.t);
}
function chipsFor(key, type, species) {
  if (key === 'meet') return ranked(MEET, type, species);
  if (key === 'love') return ranked(LOVE, type, species);
  if (key === 'signature') return ranked(SIGN, type, species);
  const g = careGroupsFor(species || '').find((x) => x.key === key);
  return g ? (g.presets || []).slice() : [];
}

function splitLabels(s) { return String(s || '').split('、').map((x) => x.trim()).filter(Boolean); }
function joinLabels(arr) { return (arr || []).map((x) => String(x || '').trim()).filter(Boolean).join('、'); }

// 摆出来的样子。src = { texts: {key: 主人写的字}, hidden: [关掉的 key] }
//   mode 'owner'：五行都摆；写过的深色 + ›，没写过的浅色默认句 +「改成 TA 自己的 ›」，关掉的多一行小锁。
//   mode 'friend'：只摆没关的；写过用主人的字，没写过用性格默认句（后台给的 hidden 已经把关掉的剔掉了）。
function buildRows(type, src, mode) {
  const s = src || {};
  const texts = s.texts || {};
  const hidden = Array.isArray(s.hidden) ? s.hidden : [];
  const owner = mode === 'owner';
  return ROWS.map((r) => {
    const own = String(texts[r.key] || '').trim();
    const off = hidden.indexOf(r.key) >= 0;
    // noDefault 的两行（怎么安抚 / 厕所遛弯）：没填不拿默认句顶上——朋友那边整行不出，主人那边提示去填
    const text = own || (r.noDefault ? (owner ? '还没填，朋友那边不显示这一行' : '') : defaultText(type, r.key));
    const cta = own ? '' : (r.noDefault ? '填一下 ›' : '改成 TA 自己的 ›');
    return { key: r.key, label: r.label, icon: r.icon, text: text, own: !!own, off: off, cta: cta };
  }).filter((x) => x.text && (owner || !x.off));
}

// ── 存 ────────────────────────────────────────────────────────────
function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null; }
function str(v) { return String(v == null ? '' : v).trim(); }
// 照护卡 cautions＝「怕：A、B；安抚：C、D」（拼法同 pkg-shop/boarding composeCard，拆法同 lib/pet-along.js fearsOf）
function fearsOf(cautions) {
  const c = str(cautions);
  if (!c) return '';
  const fear = /怕[：:]\s*([^；;]+)/.exec(c);
  if (fear) return fear[1].trim();
  return /安抚[：:]/.test(c) ? '' : c;
}
function comfortOf(cautions) { const m = /安抚[：:]\s*([^；;]+)/.exec(str(cautions)); return m ? m[1].trim() : ''; }
function composeCautions(fears, comfort) {
  const p = [];
  if (str(fears)) p.push('怕：' + str(fears));
  if (str(comfort)) p.push('安抚：' + str(comfort));
  return p.join('；');
}
// 从服务端那只宝贝（getMe / PATCH 回来的 pet）拼出五行的字 + 关掉的行
function rowsOfPet(pet) {
  const prof = obj(pet && pet.profile) || {};
  const al = obj(prof.along) || {};
  const b = obj(prof.boarding) || {};
  const sh = obj(al.share) || {};
  return {
    texts: { meet: str(al.meet), habit: str(b.habit), fears: fearsOf(b.cautions), love: str(al.love), signature: str(pet && pet.signatureMove), comfort: comfortOf(b.cautions), toilet: str(b.toilet) },
    hidden: KEYS.filter((k) => sh[k] === false),
  };
}
// 改一行（字和 / 或「朋友也能看到」）→ 发一次 PATCH。先现拿一次服务端那份再改，别拿手上可能旧了的去盖：
//   along 是整个键替换、boarding 也是整个键替换（照护卡的电话、近况、千万别喂都在里面），只动这一行对应的那一格。
//   change＝{ key, text?（不传＝字不动）, share?（不传＝开关不动）}
//   成功 resolve 服务端回来的 pet；失败 reject { kind }：
//     blocked＝这句话过不了内容检查（换个说法）　old＝后台还没更新、along 存不住（没部署前会这样）　net＝别的（网络等）
function saveRow(api, petId, change) {
  const c = change || {};
  const key = c.key;
  if (!petId || KEYS.indexOf(key) < 0) return Promise.reject({ kind: 'net' });
  return api.getMe().then((me) => {
    const pets = (me && Array.isArray(me.pets)) ? me.pets : [];
    const pet = pets.find((p) => p && p.id === petId) || ((me && me.pet && me.pet.id === petId) ? me.pet : null);
    if (!pet) throw { kind: 'net' };
    const prof = obj(pet.profile) || {};
    const old = obj(prof.along) || {};
    const along = { meet: str(old.meet), love: str(old.love), share: Object.assign({}, obj(old.share) || {}) };
    if (typeof c.share === 'boolean') along.share[key] = c.share;
    const payload = { profile: { along: along } };
    const hasText = typeof c.text === 'string';
    if (hasText && (key === 'meet' || key === 'love')) along[key] = str(c.text);
    if (hasText && key === 'signature' && str(c.text) !== str(pet.signatureMove)) payload.signatureMove = str(c.text);
    if (hasText && (key === 'habit' || key === 'fears' || key === 'comfort' || key === 'toilet')) {
      const b = Object.assign({}, obj(prof.boarding) || {});
      const before = key === 'habit' ? str(b.habit) : key === 'toilet' ? str(b.toilet) : key === 'comfort' ? comfortOf(b.cautions) : fearsOf(b.cautions);
      if (before !== str(c.text)) {
        if (key === 'habit') b.habit = str(c.text);
        else if (key === 'toilet') b.toilet = str(c.text);
        else if (key === 'comfort') b.cautions = composeCautions(fearsOf(b.cautions), c.text);
        else b.cautions = composeCautions(c.text, comfortOf(b.cautions));
        payload.profile.boarding = b;
      }
    }
    return api.updatePet(petId, payload).then((r) => {
      const saved = r && r.pet;
      // 老后台不认 along（cleanProfile 白名单里没有）→ 静默丢掉、照样 200。回来的 profile 里没有它＝没存上，不许说「改好啦」。
      if (!saved || !obj(saved.profile) || !obj(saved.profile.along)) throw { kind: 'old' };
      return saved;
    });
  }).catch((e) => {
    if (e && e.kind) throw e;
    const d = (e && obj(e.data)) || {};
    const blocked = !!(e && e.status === 422 && (e.code || d.code) === 'content_blocked' && !d.failClosed && d.reason !== 'sec_error');
    throw { kind: blocked ? 'blocked' : 'net' };
  });
}
const FAIL_TEXT = { blocked: '这句话换个说法试试', old: '这会儿还存不上，过一会儿再试试', net: '网络开小差了，待会再试试' };
function failText(e) { return FAIL_TEXT[(e && e.kind) || 'net'] || FAIL_TEXT.net; }

module.exports = { ROWS, KEYS, rowDef, defaultText, chipsFor, splitLabels, joinLabels, buildRows, fearsOf, comfortOf, composeCautions, rowsOfPet, saveRow, failText };
