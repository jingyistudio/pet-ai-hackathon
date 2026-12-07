/**
 * 真实高德验收（需要本机后端已配高德凭证，默认 http://127.0.0.1:8793/app/）：
 * 1. 我的地图逐个切换四个区域，记录底图来源、地点检索和团队步道的状态文字；
 * 2. 散步页切到「定位记录（实走）」，用浏览器定位模拟沿白鹭步道走一遍，结束后看战报和点亮。
 * 只读页面文字和 data-* 属性，不打印地图配置、凭证或带 Key 的请求。
 *
 *   PLAYWRIGHT_CORE=<playwright-core index.mjs> CHROME_PATH=<chrome> node frontend/e2e/amap-live.mjs <输出目录>
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT = process.argv[2];
const BASE = process.env.APP_URL ?? 'http://127.0.0.1:8793/app/';
if (!OUT) { console.error('用法：node frontend/e2e/amap-live.mjs <输出目录>'); process.exit(1); }
mkdirSync(OUT, { recursive: true });
const pw = await import(process.env.PLAYWRIGHT_CORE ? pathToFileURL(process.env.PLAYWRIGHT_CORE).href : 'playwright-core');
const { chromium } = pw.default ?? pw;

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
  permissions: ['geolocation'], geolocation: { latitude: 30.36, longitude: 120.02, accuracy: 8 },
});
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`页面报错：${e.message}`));
const results = [];
/** 把折线按 stepM 米加密，模拟一路走过去的定位点 */
function densify(path, stepM) {
  const out = [path[0]];
  for (let i = 1; i < path.length; i += 1) {
    const [a, b] = [path[i - 1], path[i]];
    const k = Math.cos((a[1] * Math.PI) / 180) * 111320;
    const len = Math.hypot((b[0] - a[0]) * k, (b[1] - a[1]) * 110540);
    const n = Math.max(1, Math.round(len / stepM));
    for (let j = 1; j <= n; j += 1) out.push([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n]);
  }
  return out;
}
const note = (k, v) => { results.push(`${k}：${v}`); console.log(`${k}：${v}`); };

try {
  await page.goto(`${BASE}#/start`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole('button', { name: '用示例小号「团子」' }).click();
  await page.getByText('小号性格卡').first().waitFor();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, '01-档案-性格卡.png') });

  // 选路：首页高德底图上画团队步道，换条件后推荐跟着变
  await page.getByRole('button', { name: /看适合团子的路线/ }).click();
  await page.getByText('为什么推荐这条').first().waitFor({ timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('section.liuliu-amap')?.getAttribute('data-team-route') === 'drawn', null, { timeout: 30000 });
  note('首页地图', `${await page.locator('section.liuliu-amap').first().getAttribute('data-map-source')} · ${(await page.locator('.liuliu-amap-info').first().textContent())?.trim()}`);
  const firstPick = (await page.locator('section[aria-label="今天推荐"] h1').first().textContent())?.trim();
  await page.screenshot({ path: join(OUT, '02-今天-高德底图与推荐.png') });
  await page.getByRole('button', { name: /中等/ }).click();
  await page.getByRole('button', { name: /水边/ }).click();
  await page.getByText('改推').first().waitFor({ timeout: 30000 });
  note('换成中等＋水边', `${firstPick} → ${(await page.locator('section[aria-label="今天推荐"] h1').first().textContent())?.trim()}`);
  await page.getByRole('button', { name: /近一点/ }).click();
  await page.getByRole('button', { name: /水边/ }).click();
  await page.waitForTimeout(1500);

  // 模拟散步：高德底图上小狗沿团队步道走
  await page.locator('section[aria-label="今天推荐"]').getByRole('button', { name: /开始遛/ }).click();
  await page.getByText('模拟进度').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(12000);
  note('模拟散步底图', `${await page.locator('section.liuliu-amap').first().getAttribute('data-map-source')} · 小狗标记 ${await page.locator('.liuliu-amap-dog').count()}`);
  await page.screenshot({ path: join(OUT, '03-模拟散步-高德.png') });
  await page.getByRole('button', { name: '看战报' }).waitFor({ timeout: 120000 });
  await page.getByRole('button', { name: '看战报' }).click();
  await page.getByText('今晚的战报').first().waitFor({ timeout: 15000 });
  await page.getByText('新亮起').first().waitFor({ timeout: 15000 });
  note('模拟战报', (await page.locator('header p').first().innerText()).trim());
  await page.getByRole('button', { name: '好', exact: true }).click();
  await page.getByText('记住了').first().waitFor();
  await page.getByRole('button', { name: /生成纪念地图预览/ }).click();
  await page.getByText('纪念地图预览').first().waitFor();
  await page.waitForTimeout(1200);
  note('纪念地图', `轮廓图层 ${await page.locator('[data-layer="route"]').count()} · 高德瓦片 ${await page.locator('[role="dialog"] .liuliu-amap').count()}`);
  await page.screenshot({ path: join(OUT, '04-纪念地图预览.png') });
  await page.keyboard.press('Escape');

  await page.goto(`${BASE}#/map`);
  const map = page.locator('section.liuliu-amap').first();
  await map.waitFor();
  await page.waitForFunction(() => document.querySelector('section.liuliu-amap')?.getAttribute('data-amap-state') !== 'loading', null, { timeout: 30000 });
  note('底图状态', `${await map.getAttribute('data-amap-state')} / 来源 ${await map.getAttribute('data-map-source') ?? '无'}`);
  for (const [value, name] of [['route_bailu', '白鹭公园'], ['route_yuniaoji', '玉鸟集'], ['route_yizhi_outer', '遗址公园南侧'], ['route_yuhu_shore', '玉湖公园']]) {
    await page.selectOption('select.liuliu-amap-select', value);
    await page.waitForFunction(() => {
      const t = document.querySelector('.liuliu-amap-info')?.textContent ?? '';
      return t && !t.includes('加载');
    }, null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1500);
    note(`区域 ${name}`, (await page.locator('.liuliu-amap-info').first().textContent().catch(() => '无状态文字'))?.trim());
    await page.screenshot({ path: join(OUT, `地图-${name}.png`) });
  }

  const route = await page.evaluate(async () => (await fetch('/api/routes/route_bailu')).json());
  await page.goto(`${BASE}#/walk/route_bailu`);
  await page.getByRole('button', { name: '定位记录（实走）' }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /开始记录/ }).click();
  // 沿步道每 5 米一个点、每秒喂一次（约 5 米/秒，在 6 米/秒的跳点阈值以内），模拟真实步速
  const steps = densify(route.path, 5);
  note('模拟定位点数', String(steps.length));
  for (const [lng, lat] of steps) {
    await context.setGeolocation({ longitude: lng, latitude: lat, accuracy: 8 });
    await page.waitForTimeout(1000);
  }
  await page.waitForTimeout(1500);
  const live = page.locator('section.liuliu-amap').first();
  note('散步页底图', `${await live.getAttribute('data-amap-state')} / 来源 ${await live.getAttribute('data-map-source') ?? '无'}`);
  note('实走统计', (await page.locator('dl').first().innerText()).replace(/\s+/g, ' '));
  await page.screenshot({ path: join(OUT, '定位记录-走完.png') });
  await page.getByRole('button', { name: '结束并看战报' }).click();
  await page.getByText('今晚的战报').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  note('战报副标题', (await page.locator('header p').first().innerText()).trim());
  note('实走轨迹图层', String(await page.locator('[data-layer="own-track"]').count()));
  await page.screenshot({ path: join(OUT, '定位记录-战报.png') });
  const stored = await page.evaluate(() => {
    const walks = JSON.parse(localStorage.getItem('walk_agent.walks') || '[]');
    const w = walks[0] || {};
    return { source: w.source, points: (w.track || []).length, coverage: w.coverage, distance_m: w.distance_m };
  });
  note('本机记录', JSON.stringify(stored));
  await page.goto(`${BASE}#/map`);
  await page.getByText(/已探索/).first().waitFor();
  note('我的地图', (await page.getByText(/已探索/).first().innerText()).trim());
} catch (err) {
  problems.push(`步骤失败：${err.message.split('\n')[0]}`);
  await page.screenshot({ path: join(OUT, '失败时.png') }).catch(() => {});
} finally {
  await context.close();
  await browser.close();
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
