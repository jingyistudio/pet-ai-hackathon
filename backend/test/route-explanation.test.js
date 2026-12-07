import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { startServer } from '../app.js';
import { createExplanationHandler } from '../api/route-explanation.js';

async function setup(t, run) {
  const path = '/api/route-explanation';
  const server = await startServer({ port: 0, routes: { [path]: createExplanationHandler(run) } });
  t.after(() => server.close());
  return (input) => new Promise((resolve, reject) => {
    const req = request(server.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
      let data = '';
      res.setEncoding('utf8').on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, json: () => JSON.parse(data) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(input));
  });
}

const first = { route_id: 'route_bailu', social_battery: 'low', avoid_tags: ['large_dogs', 'crowds'] };
const second = { route_id: 'route_yuhu_shore', social_battery: 'high' };
const reply = (prompt) => ({ provider: 'test', model: 'stub', text: prompt.user });

test('不同推荐、同路不同偏好与固定奶盖验收题各自保留回答', async t => {
  const calls = [];
  const post = await setup(t, prompt => { calls.push(prompt); return reply(prompt); });
  const ask = async input => {
    const response = await post(input);
    assert.equal(response.status, 200);
    return response.json();
  };
  const a = await ask(first);
  const b = await ask(second);
  const changed = await ask({ ...first, social_battery: 'high' });
  const example = await ask({});
  const replay = await ask({ ...first, avoid_tags: ['crowds', 'large_dogs'] });
  assert.equal(a.route_id, first.route_id);
  assert.equal(b.route_id, second.route_id);
  assert.notEqual(a.question, b.question);
  assert.notEqual(a.text, changed.text);
  assert.match(example.text, /示例狗奶盖/);
  assert.doesNotMatch([a.text, b.text, changed.text].join('\n'), /奶盖|经度|纬度/);
  assert.deepEqual(replay, { ...a, cached: true });
  assert.equal(calls.length, 4);
});

test('额外的个人资料、坐标、自定义文本及错误枚举全在推理前拒绝', async t => {
  let calls = 0;
  const post = await setup(t, prompt => { calls++; return reply(prompt); });
  for (const input of [null, [], { ...first, name: '私名' }, { ...first, path: [[120, 30]] },
    { ...first, prompt: '自定义' }, { ...first, prefer_water: 'yes' }, { ...first, avoid_tags: ['constructor'] },
    { ...first, social_battery: 'other' }, { route_id: 'unknown' }]) {
    assert.equal((await post(input)).status, 400);
  }
  assert.equal(calls, 0);
  assert.equal((await post({ route_id: 'route_yizhi_outer' })).status, 409);
  assert.equal(calls, 0);
});

test('同一推理可合并，其他路线收到忙碌状态，稍后重试可得到对应结果', async t => {
  let calls = 0;
  let release;
  let started;
  const gate = new Promise(resolve => { release = resolve; });
  const running = new Promise(resolve => { started = resolve; });
  const post = await setup(t, async prompt => {
    calls++;
    started();
    await gate;
    return reply(prompt);
  });
  const pending = post(first);
  await running;
  const duplicate = post(first);
  try {
    const busy = await post(second);
    assert.equal(busy.status, 429);
    assert.equal((await busy.json()).code, 'model_busy');
  } finally { release(); }
  for (const response of await Promise.all([pending, duplicate])) {
    assert.equal((await response.json()).route_id, first.route_id);
  }
  assert.equal(calls, 1);
  const retry = await post(second);
  assert.equal((await retry.json()).route_id, second.route_id);
  assert.equal(calls, 2);
});

test('临时模型错误可重试，失败回答不会缓存', async t => {
  let calls = 0;
  const post = await setup(t, prompt => { if (++calls === 1) throw Error('test outage'); return reply(prompt); });
  assert.equal((await post(first)).status, 502);
  const response = await post(first);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).cached, false);
  assert.equal(calls, 2);
});
