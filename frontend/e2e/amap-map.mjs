/**
 * 高德前端集成回归。SDK、POI、步行响应均为测试替身，不向高德发出网络请求。
 * 单独启动开发服务器以覆盖 React StrictMode。环境变量沿用 main-line.mjs。
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import { wgs84ToGcj02 } from '../../shared/walk/gcj02.js';

const core = await import(process.env.PLAYWRIGHT_CORE ? pathToFileURL(process.env.PLAYWRIGHT_CORE).href : 'playwright-core');
const chromium = (core.default ?? core).chromium;
const fixture = async name => JSON.parse(await readFile(new URL('../../mock/' + name, import.meta.url), 'utf8'));
const endpoints = { origin: [120.01, 30.37], destination: [120.012, 30.37] };
// 团队步道样本（WGS84）：高德图层要把它换成 GCJ-02 再画，且标明来自 OSM
const teamStart = [120.104, 30.358];
const mapData = {
  type: 'FeatureCollection',
  source: { attribution: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', fetched_at: '2026-12-07T05:55:04+00:00', license: 'ODbL 1.0' },
  areas: { route_yuhu_shore: { name: '玉湖公园', bbox: [120.102, 30.3549, 120.1103, 30.363], status: 'mapped_path' } },
  features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [teamStart, [120.106, 30.359]] },
    properties: { layer: 'route', route_id: 'route_yuhu_shore', name: '玉湖公园近岸', recommendation_eligible: true, geometry_version: 'test' } }],
};
const style = 'amap://styles/0123456789abcdef0123456789abcdef';

// Executed in the browser using the documented SDK callback. Nothing is added to the app bundle.
function installTestSdk() {
  const audit = window.amapTest = { maps: [], lines: [], searches: [], walkingAvailable: false };
  const toLngLat = ([lng, lat]) => ({ getLng: () => lng, getLat: () => lat });
  class TestMap {
    constructor(_element, options) {
      this.options = options;
      this.handlers = {};
      audit.maps.push(this);
    }
    on(event, listener) { this.handlers[event] = listener; }
    off(event, listener) { if (this.handlers[event] === listener) delete this.handlers[event]; }
    destroy() { this.destroyed = true; }
    setZoomAndCenter() {}
    setFitView() {}
  }
  class Marker {
    setMap() {}
    setPosition() {}
  }
  class Polyline {
    constructor(options) { this.options = options; audit.lines.push(this); }
    setMap(map) { this.removed = map === null; }
  }
  class PlaceSearch {
    search(name, done) {
      done('complete', { poiList: { pois: [{ name, location: toLngLat([120.04, 30.37]) }] } });
    }
  }
  class Walking {
    search(origin, destination, done) {
      audit.searches.push([origin, destination]);
      if (!audit.walkingAvailable) { done('no_data', {}); return; }
      const path = [origin, [120.011, 30.3702], destination].map(toLngLat);
      done('complete', { routes: [{ distance: 268, time: 201, steps: [{ path }] }] });
    }
  }
  window.AMap = { Map: TestMap, Marker, Polyline, PlaceSearch, Walking, plugin: (_name, ready) => ready() };
  const callback = new URL(document.currentScript.src).searchParams.get('callback');
  window[callback]();
}

const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false },
});
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  let sdkRequests = 0;
  const unexpected = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://webapi.amap.com' && url.pathname === '/maps') {
      if (++sdkRequests === 1) return route.abort('failed');
      return route.fulfill({ contentType: 'text/javascript', body: '(' + installTestSdk.toString() + ')();' });
    }
    if (url.origin !== new URL(origin).origin) {
      unexpected.push(url.hostname);
      return route.abort();
    }
    if (url.pathname === '/api/amap/config') return route.fulfill({ json: {
      enabled: true, key: 'test-sdk-key', serviceHost: '/_AMapService', mapStyle: style,
      walkingRoutes: { route_bailu: endpoints },
    } });
    if (url.pathname === '/mock/demo-memory.json') return route.fulfill({ json: await fixture('demo-memory.json') });
    if (url.pathname === '/api/agent/say') return route.fulfill({ json: await fixture('agent-say/outbound.json') });
    if (url.pathname === '/api/routes') return route.fulfill({ json: { items: [await fixture('routes/route_bailu.json')] } });
    if (url.pathname === '/api/map-data') return route.fulfill({ json: mapData });
    if (url.pathname === '/api/public-data') return route.fulfill({ json: { attribution: '测试', datasets: [] } });
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/_AMapService')) {
      unexpected.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });

  await page.goto(origin + '#/start');
  await page.getByRole('button', { name: '用示例小号「团子」' }).click();
  await page.waitForURL('**/#/persona');
  await page.evaluate(() => { location.hash = '/map'; });
  const map = page.getByRole('region', { name: '散步地图' });
  await map.getByText('高德地图暂时无法加载').waitFor();
  assert.equal(await map.getAttribute('data-map-source'), null);
  await map.getByRole('button', { name: '重新加载' }).click();
  await page.waitForFunction(() => window.amapTest?.maps.some(m => m.handlers.complete));
  assert.equal(await map.getAttribute('data-map-source'), null, 'SDK 加载≠底图已就绪');
  await page.evaluate(() => window.amapTest.maps.at(-1).handlers.complete());
  await page.locator('[data-map-source="amap"]').waitFor();
  const options = await page.evaluate(() => window.amapTest.maps.at(-1).options);
  assert.equal(options.mapStyle, style);
  assert.deepEqual(options.features, ['bg', 'road', 'building']);
  const selector = map.getByRole('combobox', { name: '查看地图区域' });
  await selector.selectOption('route_bailu');
  await map.getByText('步行规划暂不可用').waitFor();
  // 总览时画过的团队步道切换区域后已移除；白鹭没有样本步道，步行规划失败时图上不应有任何线
  assert.equal(await page.evaluate(() => window.amapTest.lines.filter(line => !line.removed).length), 0);
  await page.evaluate(() => { window.amapTest.walkingAvailable = true; });
  await map.getByRole('button', { name: '重试' }).click();
  await map.getByText('高德步行规划 · 268 米').waitFor();
  assert.deepEqual(await page.evaluate(() => window.amapTest.lines.at(-1).options.path),
    [endpoints.origin, [120.011, 30.3702], endpoints.destination]);
  const lookups = await page.evaluate(() => window.amapTest.searches.length);
  await selector.selectOption('route_yuhu_shore');
  await map.getByText(/玉湖公园 · 团队步道 [\d,]+ 米（OSM，已转高德坐标）/).waitFor();
  assert.equal(await page.evaluate(() => window.amapTest.searches.length), lookups);
  const shown = await page.evaluate(() => window.amapTest.lines.filter(line => !line.removed).map(line => line.options.path));
  assert.equal(shown.length, 1, '只剩团队步道一条线');
  const [gLng, gLat] = wgs84ToGcj02(teamStart);
  assert.ok(Math.abs(shown[0][0][0] - gLng) < 1e-9 && Math.abs(shown[0][0][1] - gLat) < 1e-9, '团队步道已换成高德坐标');
  assert.equal(await page.evaluate(() => window.amapTest.maps.filter(m => !m.destroyed).length), 1);
  await page.evaluate(() => { location.hash = '/me'; });
  await page.waitForFunction(() => window.amapTest.maps.every(m => m.destroyed));
  assert.equal(sdkRequests, 2);
  assert.deepEqual(unexpected, [], '不允许访问外网、旧底图或代理');
  assert.deepEqual(problems, []);
  console.log('通过：SDK 测试替身，开发版 StrictMode，底图完成事件，品牌样式与图层，失败重试，实参路线绘制，缺端点，卸载清理。外部请求已拦截。');
} finally {
  await browser?.close();
  await server.close();
}
