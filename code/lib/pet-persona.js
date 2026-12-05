// lib/pet-persona.js — 把请求体里的人格字段归一成入库形状（原在 api/pets/index.js 内，2026-07-28 原样抽出）。
// 抽出原因：商家交宠录入(T-HANDOFF)的 admin 端点也要建宠物，必须和用户自建走同一套归一规则。
// ⚠️ 8 型人格的【唯一权威数据】在 miniprogram/utils/personas.js（前端常量表）。
//    这里只做"请求体 → 列"的字段归一，不复制那张表——服务端刻意不持有第二份人格文案。
export function personaFromBody(body) {
  const p = body.persona || {};
  // 兜底默认用有效的 8 型之一（ENFP），不再写死表外的 ISFP（§7.1）。
  // 正常路径候选页 onAccept 一定带完整 persona，这里只是防御性默认、几乎不触发。
  return {
    personaType: p.code || p.type || body.personaType || 'ENFP',
    personaName: p.name || body.personaName || '社交小太阳',
    personaEmoji: p.emoji || body.personaEmoji || '☀️',
    personaTagline: p.tagline || body.personaTagline || '',
    personaMatch: p.match || body.personaMatch || '',
    personaStars: p.stars || body.personaStars || 5,
    tags: p.tags || body.tags || [],
    declaration: p.manifesto || body.declaration || '',
  };
}
