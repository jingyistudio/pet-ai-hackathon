// scripts/test-breed-care.mjs — 品种养护知识库自测（纯常量，零依赖、零成本、不连库、不用部署）。
//   跑：node scripts/test-breed-care.mjs
//   覆盖：向后兼容 / 最长键优先 / 跨物种撞名 / 阶段划分 / 出处完整性 / 文案红线。
import assert from 'node:assert';
import {
  BREED_TRAITS, DOGS, CATS,
  breedTraits, weatherTips, milestonesFor, isCat,
  breedCare, stageOf, breedStageTips, breedCards,
} from '../lib/breed-care.js';
import { SOURCES } from '../lib/breed-care/sources.js';

let pass = 0; const fails = [];
function t(name, fn) {
  try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); }
}

// ── 1) 向后兼容：reminders.js 用到的那几个入口不能变形 ──────────────
t('breedTraits 单参数仍可用，形状不变', () => {
  const r = breedTraits('金毛');
  assert.ok(r && typeof r.note === 'string', 'note 必须是字符串');
  assert.ok(Array.isArray(r.hot) || r.hot === undefined);
});
t('weatherTips 仍返回「通用 + 品种叠加」', () => {
  const generic = weatherTips('dog', '', 'heat_wave');
  const golden = weatherTips('dog', '金毛', 'heat_wave');
  assert.ok(golden.length >= generic.length, '品种要点应叠加在通用之上');
});
t('weatherTips 新增支持 rainy 的品种叠加', () => {
  const a = weatherTips('dog', '', 'rainy');
  const b = weatherTips('dog', '可卡犬', 'rainy');
  assert.ok(b.length >= a.length);
});
t('milestonesFor / isCat 不变', () => {
  assert.equal(milestonesFor('cat').length, 5);
  assert.equal(milestonesFor('dog').length, 5);
  assert.equal(isCat('猫'), true);
  assert.equal(isCat('dog'), false);
});
t('未知品种返回空对象，不抛错', () => {
  assert.deepEqual(breedTraits('外星生物'), {});
  assert.equal(breedCare('dog', '外星生物'), null);
});

// ── 2) 最长键优先：这是旧写法必然踩坑的地方 ────────────────────────
const LONGEST = [
  ['dog', '可卡布', '可卡布'],          // 不能被 '可卡' 抢走
  ['dog', '美国可卡犬', '可卡犬'],
  ['dog', '博德牧羊犬', '边境牧羊犬'],  // 不能被 '德牧' 抢走
  ['dog', '德国牧羊犬', '德牧'],
  ['dog', '迷你雪纳瑞', '雪纳瑞'],
  ['cat', '短毛波斯', '加菲'],          // 不能被 '波斯' 抢走
  ['cat', '波斯猫', '波斯'],
  ['cat', '苏格兰折耳猫', '折耳'],
];
for (const [sp, input, want] of LONGEST) {
  t(`最长键优先：${input} → ${want}`, () => {
    const c = breedCare(sp, input);
    assert.ok(c, `${input} 应该匹配到品种`);
    assert.equal(c.key, want, `匹配到了 ${c.key}`);
  });
}

// ── 2b) 审查报告（2026-08-12）抓出来的匹配坑，逐条钉住 ──────────────
t('花色不是品种：俄罗斯蓝猫不该被英短接走', () => {
  // '蓝猫' 曾经是英短的 aka → '俄罗斯蓝猫' 会被英短吃掉。花色已从 aka 剥离。
  assert.equal(breedCare('cat', '俄罗斯蓝猫'), null);
});
t('花色不是品种：美短银渐层要落到美短', () => {
  const c = breedCare('cat', '美短银渐层');
  assert.ok(c && c.key === '美短', `落到了 ${c && c.key}`);
});
t('花色不是品种：橘猫/三花不该硬判成田园', () => {
  assert.equal(breedCare('cat', '橘猫'), null);
});
t("单字别名不参与匹配：'柴狗' 要落到田园犬", () => {
  const c = breedCare('dog', '柴狗');
  assert.ok(c && c.key === '田园犬', `落到了 ${c && c.key}`);
});
t("'柴犬' 仍然落到柴犬", () => {
  assert.equal(breedCare('dog', '柴犬').key, '柴犬');
});
t("'可卡贵宾混血' 要落到可卡布，不被泰迪的 '贵宾' 抢走", () => {
  const c = breedCare('dog', '可卡贵宾混血');
  assert.ok(c && c.key === '可卡布', `落到了 ${c && c.key}`);
});
t('英文别名大小写无关', () => {
  assert.equal(breedCare('dog', 'Cockapoo').key, '可卡布');
  assert.equal(breedCare('dog', 'GOLDEN RETRIEVER').key, '金毛');
});
t('中间有空格/点号也能匹配', () => {
  assert.equal(breedCare('dog', '迷你 雪纳瑞').key, '雪纳瑞');
  assert.equal(breedCare('cat', '苏格兰·折耳猫').key, '折耳');
});
t("'哈巴狗' 不该被判成巴哥（传统指京巴）", () => {
  assert.equal(breedCare('dog', '哈巴狗'), null);
});

// ── 3) 跨物种撞名：'田园犬'(狗) 与 '田园'(猫) ──────────────────────
t('跨物种撞名靠 species 分开', () => {
  assert.equal(breedCare('dog', '中华田园犬').species, 'dog');
  assert.equal(breedCare('cat', '中华田园猫').species, 'cat');
});

// ── 4) 阶段划分 ────────────────────────────────────────────────
t('stageOf 四段边界', () => {
  assert.equal(stageOf(90, 'small'), 'puppy');
  assert.equal(stageOf(200, 'small'), 'young');
  assert.equal(stageOf(800, 'small'), 'adult');
  assert.equal(stageOf(8 * 365 + 1, 'small'), 'senior');
});
t('大型犬比小型犬更早进入老年', () => {
  const d = 6.5 * 365;
  assert.equal(stageOf(d, 'large'), 'senior');
  assert.equal(stageOf(d, 'small'), 'adult');
});
t('年龄不明时不瞎给阶段要点', () => {
  assert.equal(stageOf(null, 'small'), null);
  assert.deepEqual(breedStageTips('dog', '金毛', null), []);
});
t('breedStageTips 拿得到内容', () => {
  const tips = breedStageTips('dog', '金毛', 100);
  assert.ok(tips.length >= 1, '幼年阶段应有要点');
});

// ── 5) 数据完整性 ──────────────────────────────────────────────
const ALL = [...Object.entries(DOGS).map(([k, v]) => ['dog', k, v]),
             ...Object.entries(CATS).map(([k, v]) => ['cat', k, v])];
t(`共 ${ALL.length} 个品种`, () => assert.equal(ALL.length, 36));

for (const [sp, key, v] of ALL) {
  t(`${key}：四个阶段都有内容`, () => {
    for (const s of ['puppy', 'young', 'adult', 'senior']) {
      assert.ok(Array.isArray(v.stages[s]) && v.stages[s].length >= 1, `${s} 是空的`);
    }
  });
  t(`${key}：每条风险都挂得到出处`, () => {
    for (const r of v.risks || []) {
      assert.ok(r.source, `「${r.label}」没有出处`);
      assert.ok(SOURCES[r.source], `「${r.label}」的出处 ${r.source} 在 sources.js 里不存在`);
    }
  });
  t(`${key}：sources 里的 id 都存在`, () => {
    for (const id of v.sources || []) assert.ok(SOURCES[id], `出处 ${id} 不存在`);
  });
  t(`${key}：出处链接是 http(s)`, () => {
    for (const id of v.sources || []) {
      assert.match(SOURCES[id].url, /^https?:\/\//, `${id} 的 url 不像链接`);
    }
  });
}

// ── 6) 文案红线（对外每个字都是品牌形象）────────────────────────────
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
const SELF_DEPRECATING = /(仅供参考|不一定准|AI\s*猜|可能不准确|不保证准确)/;
const MEDICAL = /(治疗方案|包治|根治|增强免疫力|预防疾病)/;
for (const [sp, key, v] of ALL) {
  t(`${key}：卡片文案 0 emoji`, () => {
    for (const c of v.cards || []) {
      assert.ok(!EMOJI.test(c.t + c.b), `「${c.t}」里有 emoji`);
    }
  });
  t(`${key}：卡片文案不自贬`, () => {
    for (const c of v.cards || []) {
      assert.ok(!SELF_DEPRECATING.test(c.b), `「${c.t}」里有自贬词`);
    }
  });
  t(`${key}：不用医疗断言用语`, () => {
    for (const c of v.cards || []) {
      assert.ok(!MEDICAL.test(c.b), `「${c.t}」里有医疗断言`);
    }
  });
  t(`${key}：风险描述里 0 emoji`, () => {
    for (const r of v.risks || []) assert.ok(!EMOJI.test(r.label + r.watch), `「${r.label}」里有 emoji`);
  });
  //   以前是「全库统一对主人说 TA」，现在是【宠物自己开口说「我」】——AI 对话那边早就是第一人称了，
  //   手册还说 TA＝同一只宠物两种人称。翻过来之后，边界必须钉死，不然又会变成半边一种口吻。
  t(`${key}：日常卡一律第一人称（不许再出现 TA）`, () => {
    for (const c of v.cards || []) {
      assert.ok(!/TA/.test(c.t + c.b), `「${c.t}」还在用 TA，应该是宠物自己说「我」`);
    }
  });
  // 🔴 「要留心的」＝什么时候该送医院。这一段【必须保持客观】，不许改成宠物撒娇的口吻——
  //   主人会把可爱的话滑过去，真出事就晚了（COPY_VOICE_PLAYBOOK §6 三处例外之一）。
  t(`${key}：要留心的那段不许用第一人称`, () => {
    for (const r of v.risks || []) {
      assert.ok(!/(?<![你他她它])我(?!们)/.test(r.label + r.watch),
        `「${r.label}」用了第一人称——就医提示必须保持客观`);
    }
  });
  // TA 只可能出现在 risks 里了，但空格规则照旧（上次把 TA 换成我时就是这里出的错：
  //   源文写的是「 TA 」带空格，直接替换会留下「让 我凉下来」）。
  t(`${key}：TA 前后要有空格`, () => {
    for (const r of v.risks || []) {
      for (const s2 of [r.label, r.watch]) {
        assert.ok(!/TA[^\s，。、；：？！）」]/.test(s2), `「${r.label}」里 TA 后面缺空格`);
      }
    }
  });
}

// ── 6b) 引导按钮（提醒 → 对话页那三个小问题）─────────────────────
//   交互：AI 以宠物口吻说话（自称「我」）；主人点按钮 → 那句 q 发在【主人自己的气泡】里。
//   所以 q 必须是「主人对宠物说话」的口吻：宠物＝你，主人＝我。
//   2026-08-12 修过一次全站：原来主人气泡里也写「我现在该打哪些疫苗」，同一个对话里两个「我」。
const CN = /[一-鿿]/g;
for (const [sp, key, v] of ALL) {
  t(`${key}：四个阶段都有引导按钮`, () => {
    assert.ok(v.topics, '没有 topics');
    for (const s of ['puppy', 'young', 'adult', 'senior']) {
      assert.ok(Array.isArray(v.topics[s]) && v.topics[s].length >= 2, `${s} 的按钮不够`);
    }
  });
  t(`${key}：按钮字数 ≤6`, () => {
    for (const list of Object.values(v.topics || {})) {
      for (const c of list) {
        const n = (c.chip.match(CN) || []).length;
        assert.ok(n <= 6, `「${c.chip}」${n} 个字，超了`);
      }
    }
  });
  t(`${key}：问句是主人对宠物说话`, () => {
    for (const list of Object.values(v.topics || {})) {
      for (const c of list) {
        assert.ok(!/TA/.test(c.q), `「${c.chip}」的问句用了 TA，隔了一层`);
        // 「我」只允许指主人（我该/我要/我怎么/帮我/跟我/陪我…），不能指宠物
        assert.ok(!/我(这个|这身|的毛|的耳朵|这么小|长得|吃得)/.test(c.q), `「${c.chip}」的问句把宠物写成了「我」`);
      }
    }
  });
  t(`${key}：按钮不重复`, () => {
    for (const [stage, list] of Object.entries(v.topics || {})) {
      const chips = list.map((c) => c.chip);
      assert.equal(new Set(chips).size, chips.length, `${stage} 里有重复按钮`);
    }
  });
}

// ── 7) 界面接口 ────────────────────────────────────────────────
t('breedCards 返回界面要的全套', () => {
  const r = breedCards('dog', '迷你雪纳瑞');
  assert.equal(r.key, '雪纳瑞');
  assert.ok(r.cards.length >= 4, '卡片至少 4 张');
  assert.ok(r.sources.length >= 3, '出处至少 3 条');
  assert.ok(r.sources.every((s) => s.url && s.org), '每条出处都要有机构和链接');
});
t('未知品种时界面接口返回空壳而不是 null', () => {
  const r = breedCards('dog', '外星生物');
  assert.deepEqual(r.cards, []);
  assert.deepEqual(r.sources, []);
});

console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length) {
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`品种 ${ALL.length} 个（狗 ${Object.keys(DOGS).length} / 猫 ${Object.keys(CATS).length}）`
  + `｜出处 ${Object.keys(SOURCES).length} 条`
  + `｜卡片 ${ALL.reduce((n, [, , v]) => n + (v.cards || []).length, 0)} 张`
  + `｜风险 ${ALL.reduce((n, [, , v]) => n + (v.risks || []).length, 0)} 条`);

// ── 8) 年龄区间不能当精确年龄用（2026-08-13 修的真 bug，钉死）───────────
//   AI 助手补档案给的是「1 岁以内 / 1-3 岁 / 3-7 岁 / 7 岁以上」四档。
//   修之前正则会抠出区间【上界】：2 个月的小猫被算成 1 岁 → 当场推「你满 1 岁啦，粮量要调低」；
//   3 岁的猫被算成 7 岁 → 推「安排老年体检」。这不是少给，是**给错**。
{
  const R = await import('../lib/reminders.js');
  const F = await import('../lib/pet-facts.js');
  for (const a of ['1 岁以内', '1-3 岁', '3-7 岁', '7 岁以上', '大概两岁', '3~5岁']) {
    t(`年龄区间「${a}」不参与计算`, () => {
      const pet = { id: 'x', name: '测试', species: 'cat', breed: '英短', age: a, profile: {} };
      assert.equal(R.ageInDays(pet, '2026-08-13'), null, '区间被当成了精确年龄');
      assert.deepEqual(R.growthReminders(pet, '2026-08-13', new Set()), [], '区间不该触发成长提醒');
      assert.ok(!/当前阶段/.test(F.buildFactBlock(pet)), '区间不该让 AI 拿到阶段要点');
    });
  }
  for (const [a, want] of [['6个月', 180], ['2岁', 730], ['10 个月', 300]]) {
    t(`具体年龄「${a}」仍然认得`, () => {
      assert.equal(R.ageInDays({ id: 'x', species: 'cat', age: a, profile: {} }, '2026-08-13'), want);
    });
  }
  t('精确生日照常工作', () => {
    const pet = { id: 'x', name: '糖糖', species: 'cat', breed: '英短', profile: { birthday: '2026-06-10' } };
    assert.ok(R.ageInDays(pet, '2026-08-13') > 50, '生日算不出天数');
    assert.ok(/当前阶段/.test(F.buildFactBlock(pet)), '有生日就该给阶段要点');
  });
  console.log(`\n（含年龄区间回归）通过 ${pass} 项，失败 ${fails.length} 项`);
  if (fails.length) { for (const f of fails) console.error('  ✗ ' + f); process.exit(1); }
}
