// api/logs-summary.js — AI 写「成长小记 / 近况」（日记⑤ · 路由 /api/logs/summary）。
//   POST { petId } → 取该宠物最近 N 条日记(文字+类型+日期，附照片张数) → 火山豆包出一段温柔近况 →
//                    落库 pets.ai_recap（带「AI 整理」标识，前端展示）→ { ok, recap, at, basedOn }。
//   GET  ?petId=   → 返回已存的近况 { recap, at }（照护卡 boarding 展示用）。
//   🔒 私域：仅宠物主人可读写（requireOwnPet）。去数值化：提示词明令不许任何分数/连续天数/打卡。
//   🛡 内容安全：AI 出的近况会落库并出现在寄养交接卡（对外分享）→ 落库前过 checkText，不过检不落库（见下）。
//   零新增存储：复用现有 Postgres(pets.ai_recap) + 现成豆包(ARK_API_KEY)，不开新库/新桶。
import { sql } from '../lib/db.js';
import { ensureReady } from '../lib/init.js';
import { requireAuth } from '../lib/auth.js';
import { getPetById } from '../lib/pets.js';
import { corsPreflight, json, error, readJson } from '../lib/http.js';
import { arkChat, hasTextModel } from '../lib/ark-text.js'; // 豆包文本唯一出口（2026-09-22 · 旧 1.5-pro 下线中、第一发就 429）
import { checkText } from '../lib/wechat-sec.js';

const RECENT_N = 12;
const TYPE_CN = { behavior: '行为', feeding: '饮食', health: '健康', mood: '情绪', play: '玩耍', other: '其他' };

async function requireOwnPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet || pet.ownerId !== userId) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return pet;
}

function ymd(d) { return d instanceof Date ? d.toISOString().slice(0, 10) : String(d || '').slice(0, 10); }

// 调豆包出一段近况；任何失败返回 null（调用方据此回「稍后再试」，绝不伪造）。
async function genRecap(petName, logs) {
  if (!hasTextModel()) return null;
  const lines = logs.map((l) => `${l.date}·${TYPE_CN[l.type] || '记录'}：${(l.text || '').slice(0, 120)}${l.photoCount ? `（附${l.photoCount}张照片）` : ''}`).join('\n');
  const system = '你是温柔细心的宠物成长记录助手。根据主人写的日记，写一段 60~120 字、亲切自然的「近况小记」，'
    + '像朋友聊天一样概括这段时间宠物的状态和变化。只能依据日记里真实写到的内容，绝不编造没写的事。'
    + '🔒 绝对不要出现任何分数、连续天数、打卡、亲密度、等级等数字游戏式表达。不要用列表或小标题，直接写成一段温暖的话。';
  const user = `宠物名：${petName || 'TA'}\n最近的日记（从新到旧）：\n${lines}\n\n请写一段温柔的近况小记。`;
  // 总预算 10 秒：手机 callContainer 一次最多等 15 秒，后面还有内容安全和写库。
  const out = await arkChat({ tag: 'summary', temperature: 0.7, maxTokens: 400, deadlineMs: 10000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
  const txt = String((out && out.text) || '').trim();
  return txt || null;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    const auth = await requireAuth(req);

    if (req.method === 'GET') {
      const petId = String(req.query.petId || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      await requireOwnPet(petId, auth.userId);
      const { rows } = await sql`SELECT ai_recap, ai_recap_at FROM pets WHERE id = ${petId} LIMIT 1`;
      const r = rows[0] || {};
      return json(res, 200, { recap: r.ai_recap || '', at: r.ai_recap_at || null }, req);
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const petId = String(body.petId || '').trim();
      if (!petId) return json(res, 400, { error: 'petId required' }, req);
      const pet = await requireOwnPet(petId, auth.userId);
      const { rows: logRows } = await sql`
        SELECT log_date, type, text, photos FROM pet_logs
        WHERE pet_id = ${petId} AND owner_id = ${auth.userId}::uuid
        ORDER BY log_date DESC, created_at DESC LIMIT ${RECENT_N}
      `;
      if (!logRows.length) return json(res, 200, { ok: false, reason: 'no_logs', error: '还没有日记，先记几笔再让我帮你整理～' }, req);
      const logs = logRows.map((r) => ({ date: ymd(r.log_date), type: r.type, text: r.text, photoCount: Array.isArray(r.photos) ? r.photos.length : 0 }));
      const recap = await genRecap(pet.name, logs);
      if (!recap) return json(res, 200, { ok: false, reason: 'ai_unavailable', error: 'AI 整理暂时开小差，过会儿再试～' }, req);
      // 内容安全：这段近况会**落库并显示在寄养交接卡上**（那张卡是主人发给别人看的）→ 落库前必须过 checkText。
      //   ⚠️ req 一定要传：不传就拿不到 x-wx-cloudbase-access-token，只剩令牌文件一条路
      //   ——2026-08-04「内容安全装了几个月一直静默 skip」正是这个形态。
      // 降级取舍（比 api/pet/assistant.js 严一档，因为这段会持久化 + 会被分享出去）：
      //   · 微信判违规(pass=false 且非 failClosed) → 不落库、不回原文，请主人重试。
      //   · 审核服务自身报错/被限频(failClosed) → 同样不落库（宁可让主人重点一次，也不把没过检的文字
      //     写进要分享出去的卡片）；这是可重试的临时故障，不会把整个接口打挂。
      //   · 三条路都不通(skipped, reason='sec_unconfigured') → checkText 返回 pass:true，此处放行，
      //     不至于让功能整个哑掉；故障由 lastSecCheck() 探针在后台亮告警。
      const sec = await checkText(recap, { openid: auth.openid, scene: 2, req });
      if (!sec.pass) {
        return json(res, 200, {
          ok: false,
          reason: sec.failClosed ? 'sec_unavailable' : 'content_blocked',
          secReason: sec.reason || '',
          errcode: sec.errcode,
          error: '这次没整理好，过会儿再试一次～',
        }, req);
      }
      await sql`UPDATE pets SET ai_recap = ${recap}, ai_recap_at = now() WHERE id = ${petId} AND owner_id = ${auth.userId}::uuid`;
      return json(res, 200, { ok: true, recap, source: 'ai', basedOn: logs.length }, req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e);
  }
}
