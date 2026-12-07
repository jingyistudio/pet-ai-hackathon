import assert from 'node:assert/strict';
import test from 'node:test';
import { readConditions } from '../api/walk-conditions.js';
import { explanationPrompt } from '../api/route-explanation.js';

const meteo = {
  utc_offset_seconds: 28800, current: { time: '2026-12-07T13:15', temperature_2m: 12, weather_code: 61 },
  daily: { time: ['2026-12-07'], temperature_2m_min: [8], temperature_2m_max: [14], weather_code: [61] },
};

test('仅高德的有效余杭实况与预报可署名高德', async () => {
  const result = await readConditions({ key: 'test-key', fetcher: async url => {
    assert.equal(url.searchParams.get('city'), '330110');
    const base = url.searchParams.get('extensions') === 'base';
    return Response.json(base ? { status: '1', lives: [{ adcode: '330110', reporttime: '2026-12-07 14:00:00', temperature: '12', weather: '小雨' }] }
      : { status: '1', forecasts: [{ adcode: '330110', casts: [{ date: '2026-12-07', nighttemp: '6', daytemp: '13', dayweather: '小雨' }] }] });
  } });
  assert.equal(result.provider, '高德天气');
  assert.equal(result.observed_at, '2026-12-07T14:00:00+08:00');
  assert.equal(result.forecast[0].low_c, 6);
  assert.ok(!JSON.stringify(result).includes('test-key'));
});

test('高德业务失败时公开天气署名和类型随实际来源改变', async () => {
  const result = await readConditions({ key: 'test-key', fetcher: async url =>
    Response.json(url.hostname === 'restapi.amap.com' ? { status: '0' } : meteo) });
  assert.equal(result.provider, 'Open-Meteo');
  assert.equal(result.kind, '网格模型估算');
  assert.match(result.advice, /湿滑/);
});

test('缺少温度不会被当成零度', async () => {
  await assert.rejects(readConditions({ key: '', fetcher: async () => Response.json({ ...meteo, current: { ...meteo.current, temperature_2m: null } }) }));
});

test('模型解释携带 14 条规则、由引擎选出的路线和虚构问题', () => {
  const prompt = explanationPrompt();
  assert.equal(prompt.system.split('\n').length, 15);
  assert.ok(prompt.user.includes(prompt.route_name));
  assert.match(prompt.user, /20 分钟/);
});
