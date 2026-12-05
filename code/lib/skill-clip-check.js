// lib/skill-clip-check.js — 本领动作片的「看一眼」自动检查（2026-10-08 技能动画批）
//
// 为什么要有：本领片要自动出给所有绑了牌的人（不再是 72 号 / 豆丁丁那样人工把关），模型偶尔会出怪片——
//   脸变了、多一条腿、换了一只。_skillset.py 管得住「切边 / 眨眼 / 对不齐」，管不住「是不是同一只、有没有畸形」。
//   最便宜的办法：抽中间一帧，和待机首帧一起丢给现成的视觉模型问一句（每次不到一分钱）。
//
// 用法（worker 里调）：await checkSameAnimal({ refDataUrl, frameDataUrl, kind })
//   → { ok:true, same, deformed, reason } 判完了；{ ok:false, reason } 判不了（没配钥匙 / 超时 / 返回看不懂）。
//   判不了时 worker 当「没查过」放行，但在结果里标 visionUnchecked，进管理员抽查列表——不因为检查服务抖一下就让主人白等。
// 只用 fetch，不 import 库里别的东西（worker 镜像里也能用）。

const BASE = process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
const MODEL = process.env.ARK_MODEL_VISION || 'doubao-seed-2-0-mini-260428';

function extractJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}

//   欠费时火山每个请求都回 403 + AccountOverdueError 一类（建任务就失败、不出东西、不扣钱）。认出来以后做成动作那一单
//   不再接着出片 / 重出，尽早结束、退次数（tools/pet-video-pipeline/skill-job.mjs）。错误码原文没在线上核到，按名字和文案两头认。
export function isArkOverdue(text) {
  return /AccountOverdue|Overdue|overdue balance|arrears|欠费|欠款/i.test(String(text || ''));
}

// 判不了时多带两样（2026-10-19）：status＝回包状态码、detail＝回包正文前 200 字（网址抹掉）。10-19 722 趴下那一下回 http_403，
//   同一单另两段正常，回包正文没留，查不出是限流、欠费还是内容拦截。403 / 429 / 5xx 隔 1.5 秒自动再问一次，还是判不了照旧放行。
const RETRY_STATUS = (s) => s === 403 || s === 429 || s >= 500;
export async function checkSameAnimal(args) {
  const first = await checkOnce(args);
  if (first.ok || !RETRY_STATUS(Number(first.status) || 0)) return first;
  await new Promise((r) => setTimeout(r, Number(args && args.retryDelayMs) >= 0 ? Number(args.retryDelayMs) : 1500));
  const second = await checkOnce(args);
  return Object.assign({ retried: first.reason }, second); // retried＝第一次为什么没判成（再问一次以后成没成看 ok）
}

async function checkOnce({ refDataUrl, frameDataUrl, kind = '小动物', timeoutMs = 40000, fetchFn = fetch }) {
  const key = process.env.ARK_API_KEY;
  if (!key) return { ok: false, reason: 'no_key' };
  if (!refDataUrl || !frameDataUrl) return { ok: false, reason: 'no_image' };
  const text = [
    `第一张是一只${kind}的原图，第二张是同一段动画里抽出来的一帧（这只${kind}在做一个动作，姿势不同是正常的）。`,
    '只回答两件事，输出一个 JSON：',
    '{"same": true/false, "deformed": true/false, "reason": "一句话"}',
    `same：第二张还是不是【同一只】${kind}（看毛色花纹、脸型、耳朵、品种特征；姿势和角度不同不算）。`,
    'deformed：第二张有没有明显畸形——多出或少了腿 / 爪子 / 耳朵 / 尾巴，脸糊成一团或五官错位，身体断开或和别的东西融在一起。只是动作模糊、毛发略糊不算。',
  ].join('\n');
  try {
    const resp = await fetchFn(`${BASE}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: [
          { type: 'image_url', image_url: { url: refDataUrl } },
          { type: 'image_url', image_url: { url: frameDataUrl } },
          { type: 'text', text },
        ] }],
        temperature: 0.1,
        max_tokens: 200,
        response_format: { type: 'json_object' },
      }),
    });
    const raw = await resp.text().catch(() => '');
    if (!resp.ok) return { ok: false, reason: 'http_' + resp.status, status: resp.status, detail: String(raw || '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 200) };
    let j = {}; try { j = JSON.parse(raw); } catch (e) { j = {}; }
    const parsed = extractJson(j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content);
    if (!parsed || typeof parsed.same !== 'boolean' || typeof parsed.deformed !== 'boolean') return { ok: false, reason: 'bad_answer' };
    return { ok: true, same: parsed.same, deformed: parsed.deformed, reason: String(parsed.reason || '').slice(0, 80), tokens: (j.usage && j.usage.total_tokens) || 0 };
  } catch (e) {
    return { ok: false, reason: (e && e.name === 'TimeoutError') ? 'timeout' : 'error' };
  }
}
