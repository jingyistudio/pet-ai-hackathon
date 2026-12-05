// lib/pet-facts.js — 宠物「卡片同款硬事实块」的组装（档案/健康/persona 白名单字段）。
//   从 api/pet/assistant.js 抽出，主人版 AI 与寄养版沙箱 AI 两处共用同一份事实来源。
//   🔒 只含【白名单档案字段 + persona】——绝不含 pet_logs 私密日记/expenses 账本/walks 遛弯等私域。
//      （主人版另有 buildRecentBlock 读私密日记，那部分留在 assistant.js、绝不抽到这里、寄养版永不用。）
//   2026-08-12 加了品种知识块（lib/breed-care）——公开养护常识，不是私域数据，寄养版一起用没问题。
import { breedCare, stageOf } from './breed-care.js';
import { sourcesOf } from './breed-care/sources.js';
import { petAgeDays, publicAgeText } from './pet-age.js';

// 年龄（天）：优先生日精确算，否则从 age 文本粗估。
//   ⚠️ 不复用 lib/reminders.ageInDays —— 那边 import 了这边会绕成环。
//   2026-09-19 · M-AGE：改用 lib/pet-age.js 那一份（它不 import 任何东西，不会绕环）——
//   区间一律当年龄不明（「1 岁以内」「3-7 岁」，正则会抠出上界，把 2 个月的小猫算成 1 岁）、「半岁」认成 180 天、
//   年龄文字跟着写下以后过的天数长大。朋友主页的年龄和这里的品种阶段从此是同一个数，不会一个说幼年一个说 1 岁。
//   年龄不明 → 返回 null → stageOf 返回 null → 不给阶段要点（绝不默认当幼年）。
function ageDaysOf(pet) {
  return petAgeDays(pet);
}

// 'YYYY-MM-DD' → 距今天数（负=已过期）；解析不了返回 null（模型不用自己算日期）。
export function daysUntil(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return null;
  const target = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86400000);
}

export function dueText(next) {
  const d = daysUntil(next);
  if (d == null) return '';
  if (d < 0) return `已过期 ${-d} 天`;
  if (d === 0) return '今天到期';
  return `还有 ${d} 天到期`;
}

// 疫苗/驱虫每条 → 一行事实（带到期天数，模型不用自己算日期）。
export function healthLines(list, label) {
  return (Array.isArray(list) ? list : []).slice(0, 12).map((r) => {
    const parts = [r.name || label];
    if (r.date) parts.push(`${r.date} 做的`);
    if (r.next) parts.push(`下次 ${r.next}（${dueText(r.next)}）`);
    if (r.note) parts.push(String(r.note).slice(0, 40));
    return `- ${label}：${parts.join('，')}`;
  });
}

// 组「档案 + persona」硬事实块。只写有值的字段，空档案如实呈现（模型据此说「还没记这个」而非编造）。
export function buildFactBlock(pet) {
  const p = (pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const h = (p.health && typeof p.health === 'object') ? p.health : {};
  const lines = [];
  const flat = [
    pet.species ? `物种：${pet.species}` : '',
    pet.breed ? `品种：${pet.breed}` : '',
    // 年龄文字是建档那天写的：给 AI 的是按今天长大后的年龄（M-AGE 2026-09-19，和朋友主页同一个数）；推不出（区间等）就照原文给。
    pet.age ? `年龄：${publicAgeText(pet) || pet.age}` : '',
    p.birthday ? `生日：${p.birthday}` : '',
    p.sex ? `性别：${p.sex}` : '',
    (h.sterilized || p.sterilized) ? `绝育：${h.sterilized || p.sterilized}` : '',
    pet.color ? `毛色：${pet.color}` : '',
  ].filter(Boolean);
  if (flat.length) lines.push(flat.join('；'));

  const weights = Array.isArray(h.weights) ? h.weights.slice() : [];
  weights.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  if (weights.length) {
    // 单位跟着每条走（2026-09-19 · petdata-2）：仓鼠 / 鸟 / 爬宠这些按克记（unit:'g'），以前一律拼 kg，AI 会把 45 克说成 45 公斤。
    const tail = weights.slice(-5).map((w) => `${w.date || '?'} ${w.value}${w.unit === 'g' ? 'g' : 'kg'}`).join('，');
    lines.push(`体重记录（旧→新）：${tail}`);
  }
  lines.push(...healthLines(h.vaccines, '疫苗'));
  lines.push(...healthLines(h.deworming, '驱虫'));
  //   小助手却一直读不到——朋友问「最近洗过澡没」只能答「主人还没记这个」。
  lines.push(...healthLines(h.cares, '护理'));
  (Array.isArray(h.medications) ? h.medications : []).slice(0, 8).forEach((m) => {
    lines.push(`- 在用药：${[m.name, m.dosage, m.cycle, m.note].filter(Boolean).join('，')}`);
  });
  if (!((h.vaccines || []).length) && p.vaccine) lines.push(`疫苗情况（主人口述）：${p.vaccine}`);
  if (h.allergies || p.allergies) lines.push(`过敏/忌口：${h.allergies || p.allergies}`);
  if (h.history) lines.push(`病史：${h.history}`);
  if (p.fears) lines.push(`害怕：${p.fears}`);
  if (p.food) lines.push(`平时吃：${p.food}`);
  if (h.vetName || p.vet) lines.push(`常去医院：${h.vetName || p.vet}${h.vetPhone ? '（' + h.vetPhone + '）' : ''}`);

  const persona = [
    pet.personaType || pet.personaName ? `性格类型：${[pet.personaType, pet.personaName].filter(Boolean).join(' ')}` : '',
    pet.personaTagline ? `性格一句话：${pet.personaTagline}` : '',
    Array.isArray(pet.tags) && pet.tags.length ? `性格标签：${pet.tags.join('、')}` : '',
    pet.bio ? `小传：${pet.bio}` : '',
  ].filter(Boolean);
  lines.push(...persona);

  // ── 品种知识（2026-08-12）──────────────────────────────────────
  //   同一个问题，雪纳瑞和金毛的答案不该一样。把「这个品种、这个阶段」的事实喂给模型，
  //   它才答得出品种特有的东西，而不是泛泛的养宠常识。
  //   🔒 只给事实，不给结论；模型仍按自己的红线加「涉及病情请咨询兽医」。
  //   ⚠️ 故意写得短（每段各取 3 条）——事实块要和主人的档案抢 token，堆太多反而稀释了真正私有的那部分。
  const care = breedCare(pet.species, pet.breed);
  if (care) {
    const b = [`【${care.key} 这个品种】${care.note}`];
    const stage = stageOf(ageDaysOf(pet), care.size, care.species);
    if (stage && Array.isArray(care.stages[stage]) && care.stages[stage].length) {
      const label = { puppy: '幼年', young: '青年', adult: '成年', senior: '老年' }[stage];
      b.push(`当前阶段（${label}）要点：${care.stages[stage].slice(0, 3).join('；')}`);
    }
    if (Array.isArray(care.risks) && care.risks.length) {
      b.push(`这个品种要留心：${care.risks.slice(0, 3).map((r) => `${r.label}（${r.watch}）`).join('；')}`);
    }
    const orgs = sourcesOf(care.sources || []).map((s) => s.org);
    if (orgs.length) b.push(`以上依据：${[...new Set(orgs)].slice(0, 3).join('、')}`);
    lines.push(...b);
  }

  return lines.filter(Boolean).join('\n') || '（档案基本是空的，还没怎么填）';
}

//   照护卡上「健康」原来是做卡那一刻拼好的一段字（profile.boarding.careLine）：之后改了疫苗，卡上不跟着变，
//   也没有「还剩几天」；而卡上的小助手读的是最新的 profile.health——同一张卡，页面和小助手说的可能对不上。
//   这里给照护卡接口（api/pet/boarding.js）现算一份，和 buildFactBlock 读同一份 health。
//   🔒 只放照护卡本来就在展示的那几类（careLine 里有的：疫苗驱虫、过敏、在吃的药、病史、医院）+ 护理；
//      不加体重历史、不舒服、便便——对外看到的范围不扩大。
//   ⏰「今天」按北京时间算（容器跑在 UTC，同 lib/reminders dueReminders 的 todayYmd 口径）：
//      用容器日期的话，早上 8 点前「还剩几天」整体差一天，而且没人看得出是错的。
const TODO_OVERDUE_DAYS = 60; // 过期多久还列进「这几天要做的」：同 lib/reminders DUE_OVERDUE_DAYS、petdata OVERDUE_FLOOR_DAYS
const CARE_ITEMS_MAX = 6;
const ymdOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
function cnYmd(v) {
  if (v == null || v === '') return '';
  if (ymdOk(v)) return String(v);
  const t = new Date(v).getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
function ymdDiff(fromYmd, toYmd) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromYmd || ''));
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(toYmd || ''));
  if (!a || !b) return null;
  return Math.round((Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3])) / 86400000);
}
function ymdPlus(ymd, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return '';
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) + days * 86400000).toISOString().slice(0, 10);
}
function mdText(ymd) {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? `${+m[1]}月${+m[2]}日` : '';
}
function dueWord(days) {
  if (days == null) return '';
  if (days < 0) return `已过期 ${-days} 天`;
  if (days === 0) return '今天到期';
  return `还有 ${days} 天`;
}
// 同名只看最新那条（去年那针狂犬的 next 停在过去，不处理就会一直显示「已过期」）——同 lib/reminders.dueReminders。
function latestByName(list) {
  const latest = {};
  const when = (x) => String(x.date || x.next || '');
  for (const r of (Array.isArray(list) ? list : [])) {
    if (!r || typeof r !== 'object') continue;
    const k = String(r.name || '').trim();
    if (!latest[k] || when(r) > when(latest[k])) latest[k] = r;
  }
  return Object.values(latest);
}

// → { today, until, vaccines[], deworming[], cares[], meds[], allergies, history, vet:{name,phone}, todo[] }
//   疫苗 / 驱虫 / 护理每条 { name, date, next, days, due }（days＝离下次还有几天，负＝已过期；due＝现成的一句「还有 3 天」）；
//   todo 每条 { kind, name, next, days, text }，text＝现成的一行（「驱虫 · 9月18日到期」「阿莫西林 半片 · 每天两次」）。
//   opts.until＝卡的到期时刻（「这几天」到哪天为止），opts.today 只给测试用。
export function careHealthFor(pet, opts = {}) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const h = (p.health && typeof p.health === 'object') ? p.health : {};
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const today = ymdOk(opts.today) || cnYmd(Date.now());
  const until = cnYmd(opts.until) || ymdPlus(today, 7); // 主人自己预览没有到期日：按默认 7 天看
  const dated = (list, fallback) => latestByName(list)
    .map((r) => {
      const next = ymdOk(r.next);
      const days = next ? ymdDiff(today, next) : null;
      return { name: s(r.name, 40) || fallback, date: ymdOk(r.date), next, days, due: dueWord(days) };
    })
    .filter((r) => r.date || r.next)
    // 有下次的排前面、越近越前；只记了「上次」的排后面、越近越前
    .sort((a, b) => {
      if (a.days != null && b.days != null) return a.days - b.days;
      if (a.days != null) return -1;
      if (b.days != null) return 1;
      return String(b.date).localeCompare(String(a.date));
    })
    .slice(0, CARE_ITEMS_MAX);
  const vaccines = dated(h.vaccines, '疫苗');
  const deworming = dated(h.deworming, '驱虫');
  const cares = dated(h.cares, '护理');
  const meds = (Array.isArray(h.medications) ? h.medications : []).slice(0, 8)
    .map((m) => ({ name: s(m && m.name, 40), dosage: s(m && m.dosage, 40), cycle: s(m && m.cycle, 40), note: s(m && m.note, 60) }))
    .filter((m) => m.name || m.dosage || m.cycle);
  // 2026-09-19 · care-3：主人在 AI 聊天里点的「疫苗 · 一年内打过」存在扁平的 profile.vaccine（没进 health.vaccines），
  //   旧照护卡的 careLine 会带上它；这里以前只读 health，后台一上线卡上就少了这一行，卡上的小助手（buildFactBlock 读 p.vaccine）
  //   却照样答得出——页面和小助手对不上。没有逐条记录时，把口述那句放成一行（没有日期 → 不进「这几天要做的」）。
  //   老资料页的扁平 profile.medication 同理；它【不许】进「这几天要做的」，所以放在下面生成 todo 之后再补。
  const saidVaccine = s(p.vaccine, 80);
  if (!vaccines.length && saidVaccine) vaccines.push({ name: saidVaccine, date: '', next: '', days: null, due: '' });
  const saidMed = s(p.medication, 120);
  const saidMedReal = !!saidMed && !/^(无|没|没有|暂无|不用|无需|否|none|no)$/i.test(saidMed);

  // 「这几天要做的」：过期 60 天内、到卡到期那天为止要到期的疫苗 / 驱虫 / 护理，再加上在吃的药（照看的这几天每天都要做）。
  const todo = [];
  for (const [kind, list] of [['vaccine', vaccines], ['deworming', deworming], ['care', cares]]) {
    for (const r of list) {
      if (r.days == null || r.days < -TODO_OVERDUE_DAYS || r.next > until) continue;
      const when = r.days < 0 ? `已过期 ${-r.days} 天` : (r.days === 0 ? '今天到期' : `${mdText(r.next)}到期`);
      todo.push({ kind, name: r.name, next: r.next, days: r.days, text: `${r.name} · ${when}` });
    }
  }
  todo.sort((a, b) => a.days - b.days);
  for (const m of meds) {
    const what = [m.name, m.dosage].filter(Boolean).join(' ');
    todo.push({ kind: 'med', name: m.name, next: '', days: null, text: [what, m.cycle].filter(Boolean).join(' · ') });
  }
  if (!meds.length && saidMedReal) meds.push({ name: saidMed, dosage: '', cycle: '', note: '' });

  return {
    today, until,
    vaccines, deworming, cares, meds,
    allergies: s(h.allergies || p.allergies, 300),
    history: s(h.history, 300),
    vet: { name: s(h.vetName || p.vet, 100), phone: s(h.vetPhone, 40) },
    todo: todo.slice(0, 8),
  };
}

export default { daysUntil, dueText, healthLines, buildFactBlock, careHealthFor };
