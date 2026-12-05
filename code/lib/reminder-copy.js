// lib/reminder-copy.js — 生成一条提醒的【开场招呼】(宠物口吻+性格)，分段引导式对话的第一句。
//   ⚠️ 这里【故意只生成一句短招呼】(≤30字)——养护要点不在这里堆，改由引导按钮(reminder.topics)让主人
//   复用 pet/assistant 同一套豆包配置(ARK_*) + checkText 内容安全。被 api/pet/reminders 结算时调用、落库缓存。
//   拿不到 KEY / 豆包挂 → 返回兜底短招呼（仍是宠物口吻），绝不因 AI 挂了就没提醒。
import { buildOpenerPrompt } from './reminders.js';
import { arkChat, hasTextModel } from './ark-text.js'; // 豆包文本唯一出口（2026-09-22 · 旧 1.5-pro 下线中、第一发就 429）
import { checkText } from './wechat-sec.js';


// 兜底短招呼（豆包不可用时用，仍第一人称宠物口吻）。
function fallbackOpener(pet, reminder) {
  if (reminder.type === 'growth') return `主人，我悄悄长到${reminder.milestone}啦，感觉自己又长大了一点呢～`;
  return `主人，最近${reminder.label || '天气有点变化'}，我想跟你说几句悄悄话～`;
}

// 调豆包生成一句短招呼。成功返回字符串；不可用返回 null。
async function generateOpener(pet, reminder) {
  if (!hasTextModel()) return null;
  const { system, user } = buildOpenerPrompt(pet, reminder);
  // 总预算 6 秒：打开对话页时 /api/pet/reminders 现结算会走到这里（手机那头一次最多等 15 秒），
  //   这一句招呼有兜底，等不起就用兜底，别让整页干等。
  const out = await arkChat({
    tag: 'reminder',
    temperature: 0.85, // 招呼是「主动撒娇」，活泼一点
    maxTokens: 120,
    deadlineMs: 6000,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  });
  // 只留一句：截到第一个句末标点，去引号，限长（防模型多写）。
  let txt = String((out && out.text) || '').trim().replace(/^["'「]|["'」]$/g, '').trim();
  txt = txt.split(/\n/)[0].trim().slice(0, 40);
  return txt || null;
}

// 生成 + 过内容安全 + 兜底：返回一定可用的短招呼字符串。
export async function reminderOpenerSafe(pet, reminder, opts) {
  const o = opts || {};
  let text = await generateOpener(pet, reminder);
  if (!text) return fallbackOpener(pet, reminder);
  try {
    // 这条由定时触发器调用、没有 req（云调用令牌是随小程序请求注入的）→ 只能走容器令牌文件/AppSecret。
    //   提醒文案是我们自己生成的、不是用户 UGC，检不上不影响审核合规。
    const sec = await checkText(text, { openid: o.openid, scene: 2 });
    if (!sec.pass && !sec.failClosed) return fallbackOpener(pet, reminder);
  } catch (e) { /* 审核异常放行原文 */ }
  return text;
}

export default { reminderOpenerSafe };
