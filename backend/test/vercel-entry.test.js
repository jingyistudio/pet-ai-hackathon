import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import handler, { originalUrl } from '../../api/index.mjs';

test('Vercel 入口还原原始路径：带 __path 的改写和直接命中都能交给后端', () => {
  assert.equal(originalUrl('/api/index?__path=/api/health'), '/api/health');
  assert.equal(originalUrl('/api/index?__path=/_AMapService/v3/place/text&keywords=%E7%8E%89%E6%B9%96%E5%85%AC%E5%9B%AD&callback=jsonp_1_'),
    '/_AMapService/v3/place/text?keywords=%E7%8E%89%E6%B9%96%E5%85%AC%E5%9B%AD&callback=jsonp_1_');
  assert.equal(originalUrl('/api/index?__path=/mock/demo-memory.json'), '/mock/demo-memory.json');
  assert.equal(originalUrl('/api/routes/route_bailu'), '/api/routes/route_bailu');
});

test('Vercel 入口不接允许范围以外的路径', () => {
  assert.equal(originalUrl('/api/index?__path=/backend/.env'), '/api/__invalid__');
  assert.equal(originalUrl('/api/index?__path=/mock/../backend/.env'), '/api/__invalid__');
});

test('Vercel 入口能直接当 Node 处理函数用：健康检查、路线目录和示例数据都能返回', async (t) => {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(base + '/api/index?__path=/api/health');
  assert.equal(health.status, 200);
  const routes = await (await fetch(base + '/api/index?__path=/api/routes')).json();
  assert.ok(Array.isArray(routes.items) && routes.items.length > 0);
  const demo = await fetch(base + '/api/index?__path=/mock/demo-memory.json');
  assert.equal(demo.status, 200);
  const blocked = await fetch(base + '/api/index?__path=/backend/.env');
  assert.equal(blocked.status, 404);
});
