import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { json, readJson } from '../lib/http.js';
import { httpError } from '../lib/errors.js';
import { loadCatalog } from '../lib/walk-agent/catalog.js';
import { recommend } from '../lib/walk-agent/recommend.js';

export const EVIDENCE = new URL('../../agent-evidence/route-explanation.json', import.meta.url);
const RULES = new URL('../../docs/23-性格到路线规则表.md', import.meta.url);
const QUESTION = '今天只有 20 分钟，想安静点，走哪？';
const EXAMPLE = { name: '奶盖', size: 'small', age_stage: 'adult', energy: 'mid', social_battery: 'low', avoid_tags: ['large_dogs'], mbti_type: 'ISFP', voice: '温和' };
const DISTANCE = { short: '近一点', mid: '中等距离', long: '远一点' };
const BATTERY = { low: '低', mid: '中', high: '高' };
const AGE = { puppy: '幼犬', adult: '成年犬', senior: '老年犬' };
const AVOID = { large_dogs: '大型犬', strangers: '陌生犬', crowds: '多狗聚集、人多' };
const FIELDS = ['route_id', 'walk_distance', 'prefer_water', 'save_effort', 'social_battery', 'avoid_tags', 'age_stage'];

export function explanationPrompt(context = {}) {
  if (!context || typeof context !== 'object' || Array.isArray(context) || Object.keys(context).some(k => !FIELDS.includes(k))) {
    throw httpError(400, 'invalid_context', '请求只接受公开路线编号和散步偏好');
  }
  const ruleRows = readFileSync(RULES, 'utf8').split(/\r?\n/).filter(line => /^\|\s*\d+\s*\|/.test(line));
  if (ruleRows.length !== 14) throw Error('rule set incomplete');
  const system = ['你是遛遛的小号。根据下面14条规则说明这条从公开地图路网生成的候选走法。只用给定的路线名、距离和估算时间。人流、狗群、坡度和携犬准入均待核验，不推断为现场事实。时间不够建议提前原路折返。不超过90个中文字。',
    ...ruleRows.map(line => line.split('|').slice(1, 4).map(v => v.trim()).join(' '))].join('\n');
  const catalog = loadCatalog();
  if (Object.keys(context).length) {
    const route = catalog.find(r => r.id === context.route_id);
    if (!route) throw httpError(400, 'invalid_route', '请提供目录内的公开路线编号');
    if (!route.recommendation_eligible) throw httpError(409, 'view_only', route.access_note);
    const preferences = [];
    for (const [key, choices, label] of [['walk_distance', DISTANCE, '想走'], ['social_battery', BATTERY, '社交电量'], ['age_stage', AGE, '年龄段']]) {
      if (!Object.hasOwn(context, key)) continue;
      const value = context[key];
      if (typeof value !== 'string' || !Object.hasOwn(choices, value)) throw httpError(400, 'invalid_context', '不支持该散步偏好');
      preferences.push(label + '：' + choices[value]);
    }
    for (const [key, label] of [['prefer_water', '水边'], ['save_effort', '省力']]) {
      if (!Object.hasOwn(context, key)) continue;
      if (typeof context[key] !== 'boolean') throw httpError(400, 'invalid_context', '水边和省力需使用布尔值');
      if (context[key]) preferences.push('偏好' + label);
    }
    if (Object.hasOwn(context, 'avoid_tags')) {
      const tags = context.avoid_tags;
      if (!Array.isArray(tags) || tags.length > 3 || tags.some(t => typeof t !== 'string' || !Object.hasOwn(AVOID, t))) {
        throw httpError(400, 'invalid_context', '不支持该避让标签');
      }
      const labels = Object.keys(AVOID).filter(t => tags.includes(t)).map(t => AVOID[t]);
      if (labels.length) preferences.push('希望避开' + labels.join('、'));
    }
    const question = '今天为什么推荐' + route.name + '？';
    const user = [question, '本次偏好：' + (preferences.join('，') || '未选择') + '。',
      `公开地图测距 ${route.distance_m} 米，估计 ${route.duration_min} 分钟。`,
      route.water ? '地图线邻近已标注水体。' : '水边条件未经确认。',
      '现场狗群、人流、坡度、准入均未知。'].join('\n');
    return { system, user, question, route_id: route.id, route_name: route.name, geometry_version: route.geometry_version };
  }
  const { main } = recommend({ profile: EXAMPLE, walk_distance: 'short', save_effort: true }, catalog);
  if (!main) throw Error('没有适合示例条件的路线');
  const route = main.route;
  const user = ['示例狗奶盖，成年小型犬，社交电量低，避开大型犬。', QUESTION, '规则推荐：' + route.name + '，估计全程 ' + route.duration_min + ' 分钟。依据：' + main.reasons.join('、')].join('\n');
  return { system, user, question: QUESTION, route_id: route.id, route_name: route.name, geometry_version: route.geometry_version };
}

async function explain({ system, user }) {
  if (process.env.ARK_API_KEY && process.env.ARK_MODEL_TEXT) {
    const model = process.env.ARK_MODEL_TEXT;
    const response = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(35000),
      headers: { Authorization: 'Bearer ' + process.env.ARK_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: 350 }),
    });
    if (!response.ok) throw Error('model unavailable');
    const data = await response.json();
    return { provider: '火山方舟', model: data.model || model, text: data.choices?.[0]?.message?.content };
  }
  if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_MODEL) {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(35000),
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL, system, messages: [{ role: 'user', content: user }], max_tokens: 350 }),
    });
    if (!response.ok) throw Error('model unavailable');
    const data = await response.json();
    return { provider: 'Anthropic API', model: data.model, text: data.content?.filter(b => b.type === 'text').map(b => b.text).join('') };
  }
  if (process.env.LIULIU_LOCAL_MODEL_DIR) {
    const script = fileURLToPath(new URL('../scripts/local-route-model.py', import.meta.url));
    const { stdout } = await promisify(execFile)(process.env.LIULIU_PYTHON || 'python',
      [script, process.env.LIULIU_LOCAL_MODEL_DIR, system, user],
      { windowsHide: true, timeout: 85000, maxBuffer: 256 * 1024, encoding: 'utf8' });
    return { ...JSON.parse(stdout), provider: '本机推理' };
  }
  return null;
}

export function createExplanationHandler(run = explain) {
  const cache = new Map();
  let inflight;
  return async function handler(req, res) {
    if (req.method === 'GET') {
      const live_available = Boolean(process.env.LIULIU_LOCAL_MODEL_DIR || (process.env.ARK_API_KEY && process.env.ARK_MODEL_TEXT) || (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_MODEL));
      let recorded = null;
      try {
        const sample = JSON.parse(readFileSync(EVIDENCE, 'utf8'));
        if (sample.geometry_version && loadCatalog().some(route => route.id === sample.route_id && route.geometry_version === sample.geometry_version)) {
          recorded = { ...sample, mode: 'recorded' };
        }
      }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      return json(res, 200, { live_available, recorded }, req);
    }
    if (req.method !== 'POST') throw httpError(405, 'method_not_allowed', '请使用 POST');
    const origin = req.headers.origin;
    if (origin && origin !== 'http://' + req.headers.host && origin !== 'https://' + req.headers.host) throw httpError(403, 'cross_origin', '请从本机应用发起');
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw httpError(415, 'json_required', '请使用 application/json');
    const prompt = explanationPrompt(await readJson(req));
    const key = JSON.stringify([prompt.route_id, prompt.geometry_version, prompt.user]);
    const saved = cache.get(key);
    if (saved && Date.now() - Date.parse(saved.generated_at) < 15 * 60_000) return json(res, 200, { ...saved, cached: true }, req);
    if (inflight && inflight.key !== key) return json(res, 429, { code: 'model_busy', error: '小号正在解释另一条路线，请稍后重试。' }, req);
    if (!inflight) {
      const result = (async () => {
        const output = await run(prompt);
        if (!output) return null;
        if (typeof output.text !== 'string' || !output.text.trim()) throw Error('empty model reply');
        const answer = { ...output, mode: 'live', text: output.text.trim(), question: prompt.question, route_id: prompt.route_id, route_name: prompt.route_name, geometry_version: prompt.geometry_version, generated_at: new Date().toISOString(), cached: false };
        if (cache.size >= 64) cache.delete(cache.keys().next().value);
        cache.set(key, answer);
        return answer;
      })();
      inflight = { key, result: result.finally(() => { inflight = undefined; }) };
    }
    try {
      const result = await inflight.result;
      if (result) return json(res, 200, result, req);
      return json(res, 503, { code: 'model_unconfigured', error: '此服务尚未配置模型，规则推荐仍可用。' }, req);
    } catch {
      return json(res, 502, { code: 'model_unavailable', error: '模型暂未返回有效回答，请稍后重试。' }, req);
    }
  };
}

export default createExplanationHandler();
