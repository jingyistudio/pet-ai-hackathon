import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../app.js';

/** @type {{ url: string, close: () => Promise<void> }} */
let server;

before(async () => {
  server = await startServer({ port: 0 });
});

after(async () => {
  await server.close();
});

test('健康检查返回 200 和 status: ok', async () => {
  const res = await fetch(`${server.url}/api/health`);

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
});

test('未知接口返回 404 和统一错误格式', async () => {
  const res = await fetch(`${server.url}/api/nope`);

  assert.equal(res.status, 404);
  assert.deepEqual(Object.keys(await res.json()).sort(), ['code', 'error']);
});

test('请求方法不对返回 405 method_not_allowed', async () => {
  const res = await fetch(`${server.url}/api/health`, { method: 'POST' });

  assert.equal(res.status, 405);
  assert.equal((await res.json()).code, 'method_not_allowed');
});

test('处理函数崩溃时返回 500，不把内部报错文字给前端', async () => {
  const crashing = await startServer({
    port: 0,
    routes: { '/api/boom': () => { throw new Error('数据库密码是 hunter2'); } },
  });
  try {
    const res = await fetch(`${crashing.url}/api/boom`);
    const text = await res.text();

    assert.equal(res.status, 500);
    assert.equal(JSON.parse(text).code, 'internal_error');
    assert.ok(!text.includes('hunter2'));
  } finally {
    await crashing.close();
  }
});

import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';

/** 用 node:http 原样发送路径（fetch 会先把 ../ 规范化掉，测不到穿越）。 */
function rawGet(baseUrl, rawPath) {
  const { hostname, port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path: rawPath, method: 'GET' }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', text }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('同源托管页面和共享模块，并拦截路径穿越和点开头的文件', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'walk-static-'));
  await mkdir(join(root, 'prototype'));
  await mkdir(join(root, 'shared'));
  await writeFile(join(root, 'prototype', 'index.html'), '<h1>原型首页</h1>');
  await writeFile(join(root, 'prototype', '.env'), 'ARK_API_KEY=secret-in-dotfile');
  await writeFile(join(root, 'shared', 'labels.js'), 'export const x = 1;');
  await writeFile(join(root, 'secret.txt'), 'outside-the-mount');
  const app = await startServer({
    port: 0,
    mounts: { '/prototype/': join(root, 'prototype'), '/shared/': join(root, 'shared') },
  });
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

  const page = await rawGet(app.url, '/prototype/');
  assert.equal(page.status, 200);
  assert.match(page.type, /text\/html/);
  assert.match(page.text, /原型首页/);

  const mod = await rawGet(app.url, '/shared/labels.js');
  assert.equal(mod.status, 200);
  assert.match(mod.type, /javascript/);

  for (const evil of ['/prototype/../secret.txt', '/prototype/..%2f..%2fsecret.txt', '/prototype/%2e%2e/secret.txt', '/prototype/.env']) {
    const res = await rawGet(app.url, evil);
    assert.equal(res.status, 404, evil);
    assert.ok(!res.text.includes('outside-the-mount') && !res.text.includes('secret-in-dotfile'), evil);
  }
});

test('身份先用演示用户请求头 x-demo-user，没带时为 demo，非法值不采用', async () => {
  const withHeader = await (await fetch(`${server.url}/api/health`, { headers: { 'x-demo-user': 'hope' } })).json();
  const without = await (await fetch(`${server.url}/api/health`)).json();
  const evil = await (await fetch(`${server.url}/api/health`, { headers: { 'x-demo-user': '<script>' } })).json();

  assert.equal(withHeader.user, 'hope');
  assert.equal(without.user, 'demo');
  assert.equal(evil.user, 'demo');
});
