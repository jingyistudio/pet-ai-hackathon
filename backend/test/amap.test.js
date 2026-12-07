import assert from 'node:assert/strict';
import test from 'node:test';
import { startServer } from '../app.js';
import { createAmapHandler } from '../api/amap.js';

const configPath = '/api/amap/config';
const proxy = '/_AMapService';
const origin = [120.06, 30.37];
const destination = [120.061, 30.371];
const env = {
  AMAP_JS_KEY: 'public-test-key',
  AMAP_JS_SECURITY_CODE: 'private-test-code',
  AMAP_MAP_STYLE: 'amap://styles/liuliu-test',
  AMAP_WALK_ENDPOINTS: JSON.stringify({
    route_bailu: { origin, destination, privateNote: 'not public' },
    route_yuhu_shore: { origin: [30.37, 120.06], destination },
    route_other: { origin, destination },
  }),
};

async function app(t, settings, fetcher) {
  const handler = createAmapHandler({ env: settings, fetcher });
  const server = await startServer({
    port: 0, routes: { [configPath]: handler, [proxy + '/']: handler },
  });
  t.after(server.close);
  return server.url;
}

test('SDK config is explicit, private values stay on the server', async t => {
  const url = await app(t, env);
  const config = await fetch(url + configPath);
  assert.equal(config.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await config.json(), {
    enabled: true, key: env.AMAP_JS_KEY, serviceHost: proxy, mapStyle: env.AMAP_MAP_STYLE,
    walkingRoutes: { route_bailu: { origin, destination } },
  });
  for (const settings of [{ AMAP_JS_KEY: env.AMAP_JS_KEY }, { AMAP_JS_SECURITY_CODE: env.AMAP_JS_SECURITY_CODE }]) {
    const missing = await app(t, settings);
    assert.deepEqual(await (await fetch(missing + configPath)).json(), { enabled: false });
    assert.equal((await fetch(missing + proxy + '/v4/map/styles')).status, 503);
  }
  const unverified = await app(t, { ...env, AMAP_MAP_STYLE: '', AMAP_WALK_ENDPOINTS: 'invalid-json' });
  const fallback = await (await fetch(unverified + configPath)).json();
  assert.equal(fallback.mapStyle, 'amap://styles/fresh');
  assert.ok(!('walkingRoutes' in fallback));
});

test('SDK style & verified walking requests use documented fixed HTTPS targets', async t => {
  const calls = [];
  const url = await app(t, env, (upstream, options) => {
    calls.push({ upstream, options });
    return new Response('{"status":"1"}', { headers: {
      'Content-Type': 'application/json', 'Set-Cookie': 'upstream-cookie',
    } });
  });
  const response = await fetch(url + proxy + '/v4/map/styles?key=public-test-key&type=2', {
    headers: { Cookie: 'browser-cookie', Referer: url + '/app/?private=hidden' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.has('set-cookie'), false);
  assert.deepEqual(await response.json(), { status: '1' });
  assert.equal(calls[0].upstream.origin, 'https://webapi.amap.com');
  assert.equal(calls[0].upstream.pathname, '/v4/map/styles');
  assert.equal(calls[0].upstream.searchParams.get('type'), '2');
  assert.equal(calls[0].upstream.searchParams.get('jscode'), env.AMAP_JS_SECURITY_CODE);
  assert.equal(calls[0].options.redirect, 'error');
  assert.deepEqual(calls[0].options.headers, { Referer: url + '/' });
  const line = await fetch(url + proxy + '/v3/direction/walking?origin=120.06,30.37&destination=120.061,30.371');
  assert.equal(line.status, 200);
  assert.equal(calls[1].upstream.origin, 'https://restapi.amap.com');
  assert.equal(calls[1].upstream.searchParams.get('key'), env.AMAP_JS_KEY);
});

test('other credentials, origins, calls and unverified walking destinations never reach AMap', async t => {
  let count = 0;
  const url = await app(t, env, () => { count++; return Response.json({}); });
  const cases = [
    ['/v4/map/styles?key=another', {}, 403],
    ['/v4/map/styles?jscode=override', {}, 403],
    ['/v4/map/styles?callback=wrong()', {}, 400],
    ['/v4/map/styles', { method: 'POST' }, 405],
    ['/v4/map/styles', { headers: { Referer: 'https://example.org/page' } }, 403],
    ['/v4/map/styles', { headers: { 'Sec-Fetch-Site': 'cross-site' } }, 403],
    ['/v3/direction/walking?origin=0,0&destination=1,1', {}, 400],
    ['/v3/place/text', {}, 400],
    ['/v3/place/text?keywords=other', {}, 400],
    ['/v3/place/around', {}, 404],
  ];
  for (const [path, options, status] of cases) {
    assert.equal((await fetch(url + proxy + path, options)).status, status, path);
  }
  assert.equal(count, 0);
});

test('PlaceSearch forwards only the map areas to a bounded Yuhang keyword search', async t => {
  const calls = [];
  const url = await app(t, env, upstream => {
    calls.push(upstream);
    return Response.json({ status: '1', pois: [] });
  });
  for (const version of ['v3', 'v5']) {
    for (const name of ['白鹭公园', '玉鸟集', '良渚古城遗址公园南访客中心', '玉湖公园']) {
      const query = new URLSearchParams({ keywords: name, city: '010', region: '010', page: '99', page_num: '99' });
      const result = await fetch(url + proxy + '/' + version + '/place/text?' + query);
      assert.equal(result.status, 200);
      const upstream = calls.at(-1);
      assert.equal(upstream.origin, 'https://restapi.amap.com');
      assert.equal(upstream.searchParams.get('keywords'), name);
      assert.equal(upstream.searchParams.get(version === 'v3' ? 'city' : 'region'), '330110');
      assert.equal(upstream.searchParams.get(version === 'v3' ? 'offset' : 'page_size'), '8');
      assert.equal(upstream.searchParams.get(version === 'v3' ? 'page' : 'page_num'), '1');
      assert.equal(upstream.searchParams.get(version === 'v3' ? 'citylimit' : 'city_limit'), 'true');
      assert.equal(upstream.searchParams.get('jscode'), env.AMAP_JS_SECURITY_CODE);
    }
  }
});

test('upstream failures and echoes never expose the security code', async t => {
  for (const result of [
    () => new Response(env.AMAP_JS_SECURITY_CODE),
    () => new Response(env.AMAP_JS_SECURITY_CODE, { status: 403 }),
    () => { throw new Error(env.AMAP_JS_SECURITY_CODE); },
  ]) {
    const url = await app(t, env, result);
    const response = await fetch(url + proxy + '/v4/map/styles');
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { code: 'amap_upstream_error' });
  }
});

test('JSONP 回调按脚本返回：上游标 application/json 时改成 JavaScript，否则浏览器在 nosniff 下拒绝执行', async t => {
  const upstreamBody = (cb) => `${cb}({"status":"1","info":"OK","pois":[]})`;
  const fetcher = async (url) => new Response(upstreamBody(new URL(url).searchParams.get('callback')), {
    status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' },
  });
  const url = await app(t, env, fetcher);
  const jsonp = await fetch(url + proxy + '/v3/place/text?keywords=' + encodeURIComponent('玉湖公园') + '&callback=jsonp_88_');
  assert.equal(jsonp.status, 200);
  assert.match(jsonp.headers.get('content-type'), /^application\/javascript/);
  assert.equal(jsonp.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await jsonp.text(), upstreamBody('jsonp_88_'));

  const plain = await fetch(url + proxy + '/v3/place/text?keywords=' + encodeURIComponent('玉湖公园'));
  assert.match(plain.headers.get('content-type'), /^application\/json/);
});

test('JSONP 正文不是以请求的回调名开头时，不当脚本返回', async t => {
  const fetcher = async () => new Response('alert(1)', { status: 200, headers: { 'content-type': 'application/json' } });
  const url = await app(t, env, fetcher);
  const res = await fetch(url + proxy + '/v3/place/text?keywords=' + encodeURIComponent('玉湖公园') + '&callback=jsonp_9_');
  assert.doesNotMatch(res.headers.get('content-type') || '', /javascript/);
});
