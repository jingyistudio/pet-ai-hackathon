/**
 * 主线一口气跑完并录屏：档案 → 今天怎么遛（为什么推荐）→ 我的地图 → 模拟遛狗点亮 → 战报 → 纪念地图预览 → 地图已点亮，
 * 再看两张远期概念页。每一步截图；页面报错或断言不成立就退出码 1。
 *
 *   先起本机后端（backend: npm start），再：
 *   PLAYWRIGHT_CORE=<playwright-core 的 index.js 路径> CHROME_PATH=<chrome.exe> node frontend/e2e/main-line.mjs <输出目录>
 * 不带 PLAYWRIGHT_CORE 就按包名 playwright-core 找；不带 CHROME_PATH 就用 Playwright 自带的浏览器。
 */
import { mkdirSync, readdirSync, renameSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT = process.argv[2];
const BASE = process.env.APP_URL ?? 'http://127.0.0.1:8787/app/';
if (!OUT) {
  console.error('用法：node frontend/e2e/main-line.mjs <输出目录>');
  process.exit(1);
}
const pw = await import(process.env.PLAYWRIGHT_CORE ? pathToFileURL(process.env.PLAYWRIGHT_CORE).href : 'playwright-core');
const { chromium } = pw.default ?? pw;
const shots = join(OUT, '截图');
const videoDir = join(OUT, '录屏-临时');
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
  recordVideo: { dir: videoDir, size: { width: 390, height: 844 } },
});
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`页面报错：${e.message}`));
page.on('response', r => {
  if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`);
});
page.on('console', (m) => m.type() === 'error' && problems.push(`console.error：${m.text()}`));

let n = 0;
const shot = async (name) => {
  n += 1;
  await page.screenshot({ path: join(shots, `${String(n).padStart(2, '0')}-${name}.png`) });
  console.log(`截图 ${n} ${name}`);
};
const expectText = async (text) => {
  await page.getByText(text, { exact: false }).first().waitFor({ timeout: 15000 });
};
const pause = (ms) => page.waitForTimeout(ms);
const liveRoute = (id) => page.locator('[data-layer="route"][data-route-id="' + id + '"]').first();
async function checkRouteDrawing(view, routes) {
  const line = page.locator('svg[data-map-view="' + view + '"] path[data-layer="route"]').first();
  await line.waitFor({state:'attached'});
  const id = await line.getAttribute('data-route-id');
  const coordinates = routes.find(r => r.id === id).path;
  const numbers = (await line.getAttribute('d')).match(/-?[\d.]+/g).map(Number);
  assert.equal(numbers.length, coordinates.length * 2, 'SVG 顶点数不符：' + id);
  // Compare all vertices using two independently inferred screen axes. A decorative path with the same number of points fails.
  for (const axis of [0, 1]) {
    const values = coordinates.map(point => point[axis]);
    const low = values.indexOf(Math.min(...values)), high = values.indexOf(Math.max(...values));
    if (values[high] === values[low]) continue;
    const minPixel = numbers[2*low + axis], maxPixel = numbers[2*high + axis];
    const scale = (maxPixel - minPixel) / (values[high] - values[low]);
    assert.ok(axis === 0 ? scale > 0 : scale < 0, '投影方向不符');
    for (let i = 0; i < values.length; i++) {
      assert.ok(Math.abs(numbers[2*i + axis] - (minPixel + scale * (values[i] - values[low]))) < 0.25, '绘制几何偏离源坐标：' + id);
    }
  }
}
const getApi = async (path) => {
  const response = await page.request.get(new URL(path, BASE).href);
  assert.equal(response.status(), 200, path);
  return response.json();
};

try {
  await page.goto(`${BASE}#/start`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expectText('每走一次，地图亮一点');
  await shot('开始页');

  await page.getByRole('button', { name: '用示例小号「团子」' }).click();
  await expectText('小号性格卡');
  await pause(800);
  await shot('档案-性格卡');

  await page.getByRole('button', { name: /看适合团子的路线/ }).click();
  await expectText('为什么推荐这条');
  await expectText('规则生成');
  const [map, catalog] = await Promise.all([getApi('/api/map-data'), getApi('/api/routes')]);
  const routeIds = map.features.filter(f => f.properties.layer === 'route').map(f => f.properties.route_id);
  assert.ok(routeIds.length > 0, '地图未返回路线');
  assert.deepEqual([...routeIds].sort(), catalog.items.map(r => r.id).sort());
  const road = page.locator('[data-layer="road"][data-osm-id]').first();
  await road.waitFor({state:'attached'});
  const renderedRoad = await road.getAttribute('data-osm-id');
  assert.ok(map.features.some(f => f.properties.layer === 'road' && String(f.properties.osm_id) === renderedRoad), '浏览器绘制的道路应来自地图响应');
  await checkRouteDrawing('today', catalog.items);
  await pause(900);
  await shot('今天怎么遛-推荐');
  await page.getByText('为什么推荐这条').first().scrollIntoViewIfNeeded();
  await pause(400);
  await shot('为什么推荐-选路过程');
  await page.getByText('小号查了这些').first().scrollIntoViewIfNeeded();
  await pause(400);
  await shot('有出处的提醒');

  await page.getByRole('button', { name: /中等/ }).click();
  const changed = page.waitForResponse(response => {
    if (!response.url().endsWith('/api/agent/say') || response.request().method() !== 'POST') return false;
    const request = response.request().postDataJSON();
    return request.walk_distance === 'mid' && request.prefer_water === true;
  });
  await page.getByRole('button', { name: /水边/ }).click();
  const recommendation = (await (await changed).json()).routes.find(r => !r.alternate);
  assert.ok(routeIds.includes(recommendation.id), '变更偏好后应使用有来源的路线');
  await liveRoute(recommendation.id).waitFor({state:'attached'});
  await pause(900);
  await page.getByText('为什么推荐这条').first().scrollIntoViewIfNeeded();
  await shot('换成中等加水边-推荐跟着变');
  await page.getByRole('button', { name: /近一点/ }).click();
  await page.getByRole('button', { name: /水边/ }).click();
  await pause(1200);

  await page.getByRole('link', { name: '地图' }).click();
  await expectText('已探索 0%');
  await checkRouteDrawing('overview', catalog.items);
  await pause(900);
  await shot('我的地图-点亮前');

  await page.getByRole('button', { name: /开始遛/ }).click();
  await expectText('模拟遛狗');
  const chosenId = page.url().split('/').pop();
  const chosenRoute = catalog.items.find(route => route.id === chosenId);
  assert.ok(chosenRoute?.geometry_version, '所选路线必须对应有版本的实图');
  await liveRoute(chosenId).waitFor({state:'attached'});
  await checkRouteDrawing('walk', catalog.items);
  await pause(14000);
  await shot('模拟遛狗-走到一半');
  await page.getByRole('button', { name: '看战报' }).waitFor({ timeout: 120000 });
  await pause(600);
  await shot('这段走完啦');
  await page.getByRole('button', { name: '看战报' }).click();
  await expectText('新亮起');
  await liveRoute(chosenId).waitFor({state:'attached'});
  await checkRouteDrawing('report', catalog.items);
  await pause(1200);
  await shot('今晚的战报-新亮起');

  await page.getByRole('button', { name: /生成纪念地图预览/ }).click();
  await expectText('纪念地图预览');
  if (chosenRoute.distance_m > 400) {
    const shared = page.locator('svg[data-map-view="share"]');
    await shared.waitFor();
    assert.equal(await shared.locator('[data-layer="road"],[data-layer="label"],[data-osm-id]').count(),0,'纪念轮廓不能泄露周边街道');
    assert.equal(await shared.locator('path[data-layer="route"]').count(),1);
  }
  await pause(900);
  await shot('纪念地图预览');
  await page.keyboard.press('Escape');
  await pause(500);

  await page.getByRole('button', { name: /^好$/ }).or(page.getByRole('button', { name: '好', exact: true })).first().click();
  await expectText('记住了');
  await page.getByRole('button', { name: /看我的地图/ }).click();
  const totalDistance = catalog.items.filter(r => r.recommendation_eligible).reduce((sum, r) => sum + r.distance_m, 0);
  await expectText('已探索 ' + Math.round(100 * chosenRoute.distance_m / totalDistance) + '%');
  await pause(900);
  await shot('我的地图-已点亮');

  await page.getByRole('link', { name: /选一只本地狗/ }).click();
  await expectText('远期概念');
  await pause(600);
  await shot('概念-无宠访客选狗');
  await page.goto(`${BASE}#/merchant`);
  await page.getByRole('button', { name: '预览示例任务' }).click();
  await pause(600);
  await shot('概念-商家设置福利');
} catch (err) {
  problems.push(`步骤失败：${err.message.split('\n')[0]}`);
  await page.screenshot({ path: join(shots, '失败时.png') }).catch(() => {});
} finally {
  await context.close();
  await browser.close();
  const [video] = readdirSync(videoDir);
  if (video) renameSync(join(videoDir, video), join(OUT, '主线录屏.webm'));
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`主线跑完，共 ${n} 张截图，录屏在 ${join(OUT, '主线录屏.webm')}`);
