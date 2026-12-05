import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient, ApiError } from '../api/client.js';

test('请求成功时返回后端给的数据', async () => {
  const client = createApiClient({
    request: async () => ({ status: 200, data: { status: 'ok' } }),
  });

  const data = await client.get('/api/health');

  assert.deepEqual(data, { status: 'ok' });
});

test('后端返回错误时抛出带 code 和状态码的 ApiError', async () => {
  const client = createApiClient({
    request: async () => ({ status: 400, data: { error: '缺少宠物档案', code: 'missing_profile' } }),
  });

  await assert.rejects(client.get('/api/agent/say'), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'missing_profile');
    assert.equal(err.status, 400);
    assert.equal(err.message, '缺少宠物档案');
    return true;
  });
});

test('后端错误没带 code 时按状态码生成 http_<状态码>', async () => {
  const client = createApiClient({
    request: async () => ({ status: 500, data: { error: 'Internal Server Error' } }),
  });

  await assert.rejects(client.get('/api/health'), { code: 'http_500', status: 500 });
});

test('网络失败时抛出 code 为 network 的 ApiError', async () => {
  const client = createApiClient({
    request: async () => { throw new TypeError('Failed to fetch'); },
  });

  await assert.rejects(client.get('/api/health'), { name: 'ApiError', code: 'network' });
});

test('超过超时时间没有返回时抛出 code 为 timeout 的 ApiError', async () => {
  const client = createApiClient({
    request: () => new Promise(() => {}),
    timeoutMs: 20,
  });

  await assert.rejects(client.get('/api/agent/say'), { name: 'ApiError', code: 'timeout' });
});

test('POST 把请求体转成 JSON，并带上默认请求头', async () => {
  /** @type {any} */
  let seen;
  const client = createApiClient({
    baseUrl: 'http://localhost:8787',
    headers: { 'x-demo-user': 'demo' },
    request: async (input) => { seen = input; return { status: 200, data: { reply: '汪' } }; },
  });

  const data = await client.post('/api/agent/say', { phase: 'outbound' });

  assert.deepEqual(data, { reply: '汪' });
  assert.equal(seen.method, 'POST');
  assert.equal(seen.url, 'http://localhost:8787/api/agent/say');
  assert.equal(seen.headers['content-type'], 'application/json');
  assert.equal(seen.headers['x-demo-user'], 'demo');
  assert.deepEqual(JSON.parse(seen.body), { phase: 'outbound' });
});
