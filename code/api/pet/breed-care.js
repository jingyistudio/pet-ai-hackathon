// api/pet/breed-care.js — 「TA 的品种小档案」（路由 /api/pet/breed-care）。
//   给主人看的那一屏：这个品种要留心什么、现在这个阶段该注意什么、日常照顾卡片、常见误区、
//   以及每条依据的出处（机构 + 标题 + 链接，用户点得开）。
//
//   数据源 = lib/breed-care（36 个品种 × 四个生命阶段 + 222 条权威出处），纯常量查表，零 DB 零网络。
//   🔴 为什么走接口而不是把数据打进小程序包：三个文件加起来 260KB，而包体已经 1.67MB、上限 2MB——
//      塞进去会顶到天花板。走接口 = 包体零增长、一份数据不会漂。代价是要联网（内容是公开常识，可缓存）。
//
//   🔒 边界：只回公开养护常识 + 这只宠物的品种/年龄推导，不含任何私域数据（日记/账本/主人信息）。
//      未经执业兽医审核 —— 界面上不许写「兽医审核过」，只能说「每条都标了出处，你可以自己点开看」。

import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { petRole } from '../../lib/pet-access.js';
import { corsPreflight, json, error } from '../../lib/http.js';
import { breedCare, stageOf, breedCards } from '../../lib/breed-care.js';
import { ageInDays } from '../../lib/reminders.js';

const STAGE_LABEL = { puppy: '幼年', young: '青年', adult: '成年', senior: '老年' };

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: '只支持 GET' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const petId = String((req.query && req.query.petId) || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);

    const pet = await getPetById(petId);
    // 家人一起养（2026-09-30 · 2c）：品种怎么养是通用知识、不含主人的任何东西，家人也能看。
    if (!pet || !(await petRole(pet, auth.userId))) return json(res, 403, { error: 'forbidden' }, req);

    const care = breedCare(pet.species, pet.breed);
    if (!care) {
      // 没填品种、或填的词我们认不出 —— 如实说，并把「去填」的钩子给前端。
      //   刻意不猜、不给通用内容：给一份看起来像但其实不是 TA 的档案，比空着更糟。
      return json(res, 200, {
        ok: true, known: false,
        breedText: pet.breed || '',
        hint: pet.breed ? '这个品种我们还没收录' : '还不知道 TA 是什么品种',
      }, req);
    }

    // 年龄 → 生命阶段。⚠️ 年龄不明（没生日、或只有「1-3 岁」这种区间）时 stageOf 返回 null，
    //    这时**不给阶段要点**——宁可少给，也不能按错的阶段说话。
    const days = ageInDays(pet, null);
    const stage = stageOf(days, care.size, care.species);
    const view = breedCards(pet.species, pet.breed);

    return json(res, 200, {
      ok: true,
      known: true,
      breed: care.key,                 // 匹配到的知识库品种（可能与主人填的写法不同）
      breedText: pet.breed || care.key, // 主人自己填的原文，界面上优先显示这个
      note: care.note,
      stage: stage || null,
      stageLabel: stage ? STAGE_LABEL[stage] : null,
      stageTips: stage ? (care.stages[stage] || []) : [],
      // 年龄不明时给前端一个明确的钩子，让它去引导补生日（而不是默默少一块）
      needAge: !stage,
      cards: view.cards,
      risks: view.risks,
      myths: view.myths,
      sources: view.sources,
    }, req);
  } catch (e) {
    error(res, e, req);
  }
}
