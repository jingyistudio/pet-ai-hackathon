import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { ApiError } from '../api/client.js';
import { createWalkAgentApi, mockFileForSay, shouldFallBack } from '../api/walk-agent.js';

/** 假客户端：按路径返回，记录每次请求。 */
function fakeClient(handlers) {
  const calls = [];
  const run = async (method, path, body) => {
    calls.push({ method, path, body });
    const h = handlers[path];
    if (!h) throw new ApiError('not_found', `没有 ${path}`, 404);
    return typeof h === 'function' ? h(body) : h;
  };
  return { calls, get: (p) => run('GET', p), post: (p, b) => run('POST', p, b) };
}

test('小号说话对 mock 文件：选水边用 outbound-water.json', () => {
  assert.equal(mockFileForSay({ moment: 'outbound' }), 'agent-say/outbound.json');
  assert.equal(mockFileForSay({ moment: 'outbound', prefer_water: true }), 'agent-say/outbound-water.json');
  assert.equal(mockFileForSay({ moment: 'departure' }), 'agent-say/departure.json');
  assert.equal(mockFileForSay({ moment: 'after' }), 'agent-say/after.json');
  assert.throws(() => mockFileForSay({ moment: 'lunch' }), ApiError);
});

test('对到的 mock 文件都真的存在', async () => {
  const files = ['agent-say/outbound.json', 'agent-say/outbound-water.json', 'agent-say/departure.json', 'agent-say/after.json', 'trips.json', 'demo-memory.json', 'routes/route_bailu.json'];
  for (const f of files) await access(new URL(`../../mock/${f}`, import.meta.url));
});

test('本机版：接口正常时用接口返回', async () => {
  const records = [];
  const client = fakeClient({ '/api/trips': { items: [] } });
  const api = createWalkAgentApi({ client, mode: 'api', onCall: (r) => records.push(r) });
  const res = await api.trips();
  assert.deepEqual(res, { data: { items: [] }, origin: 'api', fallback_reason: null });
  assert.equal(records[0].endpoint, 'trips');
  assert.equal(records[0].origin, 'api');
});

test('本机版：接口还没做（404）时退回 mock，并记下原因', async () => {
  const records = [];
  const client = fakeClient({ '/mock/agent-say/departure.json': { sample: true, cards: [] } });
  const api = createWalkAgentApi({ client, mode: 'api', onCall: (r) => records.push(r) });
  const res = await api.say({ moment: 'departure', route_id: 'route_bailu' });
  assert.equal(res.origin, 'mock');
  assert.equal(res.fallback_reason, 'not_found');
  assert.deepEqual(client.calls.map((c) => c.path), ['/api/agent/say', '/mock/agent-say/departure.json']);
  assert.equal(records[0].fallback_reason, 'not_found');
});

test('请求本身写错（400）不退回 mock，照常报错', async () => {
  const client = fakeClient({
    '/api/agent/say': () => {
      throw new ApiError('invalid_request', '缺 profile', 400);
    },
  });
  const api = createWalkAgentApi({ client, mode: 'api' });
  await assert.rejects(api.say({ moment: 'outbound' }), (e) => e.code === 'invalid_request');
  assert.equal(shouldFallBack(new Error('x')), false);
  assert.equal(shouldFallBack(new ApiError('timeout', 'x')), true);
});

test('严格接口模式在服务不可用时只报告真实错误', async () => {
  const client = fakeClient({ '/mock/trips.json': { items: [{ name: '旧示例' }] } });
  const api = createWalkAgentApi({ client, mode: 'api', allowMockFallback: false });
  await assert.rejects(api.trips(), (err) => err.code === 'not_found');
  assert.deepEqual(client.calls.map((call) => call.path), ['/api/trips']);
});

test('录音转文字失败不退回 mock 文字', async () => {
  const client = fakeClient({ '/mock/asr.json': { text: '今天怎么遛？' } });
  const api = createWalkAgentApi({ client, mode: 'api' });
  await assert.rejects(api.asr({ format: 'wav', sample_rate: 16000, audio_base64: 'UklG' }), (e) => e.code === 'not_found');
  const pub = createWalkAgentApi({ client, mode: 'mock' });
  await assert.rejects(pub.asr({ format: 'wav', sample_rate: 16000, audio_base64: 'UklG' }), (e) => e.code === 'unsupported');
});

test('录音转文字单独为本地模型预留一分钟，其他请求保持默认超时', async () => {
  const times = [];
  const client = { get: async () => ({}), post: async (path, _body, timeout) => { times.push([path, timeout]); return {}; } };
  const api = createWalkAgentApi({ client, mode: 'api', allowMockFallback: false });
  await api.asr({ format: 'wav', sample_rate: 16000, audio_base64: 'UklG' });
  await api.say({ moment: 'outbound' });
  assert.deepEqual(times, [['/api/asr', 60000], ['/api/agent/say', undefined]]);
});

test('公开版：只读 mock，不发 /api 请求，路径相对页面', async () => {
  const client = fakeClient({ './mock/routes/route_bailu.json': { id: 'route_bailu' }, './mock/demo-memory.json': { profile: {} } });
  const api = createWalkAgentApi({ client, mode: 'mock', mockBase: './mock' });
  const res = await api.route('route_bailu');
  assert.equal(res.origin, 'mock');
  assert.equal(res.fallback_reason, null);
  await api.demoMemory();
  assert.ok(client.calls.every((c) => !c.path.startsWith('/api')));
});

test('路线编号不合法时直接报错，不拼进路径', () => {
  const api = createWalkAgentApi({ client: fakeClient({}), mode: 'api' });
  assert.throws(() => api.route('../../etc'), (e) => e.code === 'invalid_request');
  assert.throws(() => createWalkAgentApi({ client: fakeClient({}), mode: 'prod' }), TypeError);
});

test('记录耗时', async () => {
  let t = 0;
  const records = [];
  const client = fakeClient({ '/api/trips': () => { t += 120; return { items: [] }; } });
  await createWalkAgentApi({ client, mode: 'api', clock: () => t, onCall: (r) => records.push(r) }).trips();
  assert.equal(records[0].ms, 120);
});
