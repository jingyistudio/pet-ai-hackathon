import { json } from '../lib/http.js';
import { httpError } from '../lib/errors.js';

const REGION = '杭州余杭 · 良渚';
const AMAP_DOC = 'https://lbs.amap.com/api/webservice/guide/api/weatherinfo';
const OPEN_METEO_DOC = 'https://open-meteo.com/en/docs';
const TTL = 10 * 60_000;
let latest;
let pending;

async function getJson(url, fetcher) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(6500) });
  if (!response.ok) throw Error('weather provider failed');
  return response.json();
}

function temperature(value) {
  if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) throw Error('temperature unavailable');
  return Number(value);
}

function sky(code) {
  if (code == null || !Number.isInteger(code)) throw Error('weather code unavailable');
  if (code <= 3 && code >= 0) return ['晴', '大致晴朗', '多云', '阴'][code];
  if ([45, 48].includes(code)) return '有雾';
  if ([51, 53, 55, 56, 57].includes(code)) return '毛毛雨';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return '有雨';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return '降雪';
  if ([95, 96, 99].includes(code)) return '雷雨';
  throw Error('unrecognised weather code');
}

async function amap(key, fetcher) {
  const read = (extension) => {
    const url = new URL('https://restapi.amap.com/v3/weather/weatherInfo');
    url.search = new URLSearchParams({ city: '330110', extensions: extension, key }).toString();
    return getJson(url, fetcher);
  };
  const [live, forecast] = await Promise.all([read('base'), read('all')]);
  const point = live.lives?.[0];
  const days = forecast.forecasts?.[0];
  if (live.status !== '1' || forecast.status !== '1' || point?.adcode !== '330110' || days?.adcode !== '330110' || !point.reporttime || !point.weather || !days.casts?.length) throw Error('AMap data unavailable');
  return {
    provider: '高德天气', provider_url: AMAP_DOC, kind: '区域实况', observed_at: point.reporttime.replace(' ', 'T') + '+08:00',
    temperature_c: temperature(point.temperature), condition: point.weather,
    forecast: days.casts.slice(0, 2).map(d => ({ date: d.date, low_c: temperature(d.nighttemp), high_c: temperature(d.daytemp), condition: d.dayweather })),
  };
}

async function openMeteo(fetcher) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  // 只查询公共街区的固定坐标。
  url.search = new URLSearchParams({ latitude: '30.38', longitude: '120.04', timezone: 'Asia/Shanghai', current: 'temperature_2m,weather_code', daily: 'temperature_2m_min,temperature_2m_max,weather_code', forecast_days: '2' }).toString();
  const data = await getJson(url, fetcher);
  if (data.utc_offset_seconds !== 28800 || !data.current?.time || !data.daily?.time?.length) throw Error('weather response incomplete');
  return {
    provider: 'Open-Meteo', provider_url: OPEN_METEO_DOC, kind: '网格模型估算', observed_at: data.current.time + ':00+08:00',
    temperature_c: temperature(data.current.temperature_2m), condition: sky(data.current.weather_code),
    forecast: data.daily.time.map((date, i) => ({ date, low_c: temperature(data.daily.temperature_2m_min[i]), high_c: temperature(data.daily.temperature_2m_max[i]), condition: sky(data.daily.weather_code[i]) })),
  };
}

export async function readConditions({ key = process.env.AMAP_WEB_KEY, fetcher = fetch } = {}) {
  let data;
  if (key) {
    try { data = await amap(key, fetcher); } catch { /* 备用来源在响应中署名。 */ }
  }
  data ??= await openMeteo(fetcher);
  const advice = /雷|雨|雪|雾/.test(data.condition) ? '出门前看一眼路面，湿滑或能见度差时可以缩短这圈。'
    : data.temperature_c >= 30 ? '今天偏热，选短一点的阴凉路，给它留出休息时间。' : '按今天的精力选路，出发前再看看现场路况。';
  return { ...data, area: REGION, fetched_at: new Date().toISOString(), advice };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') throw httpError(405, 'method_not_allowed', '请使用 GET');
  if (!latest || Date.now() - Date.parse(latest.fetched_at) > TTL) {
    pending ??= readConditions().then(value => (latest = value)).finally(() => { pending = undefined; });
    try { await pending; } catch { return json(res, 503, { code: 'weather_unavailable', error: '天气服务暂不可用，请稍后重试。' }, req); }
  }
  return json(res, 200, latest, req);
}
