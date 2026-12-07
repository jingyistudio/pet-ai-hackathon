import { describe, expect, it } from 'vitest';
import outbound from '../../../mock/agent-say/outbound.json';
import outboundWater from '../../../mock/agent-say/outbound-water.json';
import departure from '../../../mock/agent-say/departure.json';
import after from '../../../mock/agent-say/after.json';
import routeBailu from '../../../mock/routes/route_bailu.json';
import routeShore from '../../../mock/routes/route_yuhu_shore.json';
import trips from '../../../mock/trips.json';
import { ParseError, WATER_NOTICE, parseAfter, parseAsrText, parseDeparture, parseOutbound, parseRoute, parseSources, parseTrips } from './parse';
import { collectLabeled, collectSources, deriveBackstage } from './backstage';
import { avoidText, coarseTime, formatDistance, formatMinutes, formatWalkTime } from './format';
import { hrefOf, parseHash } from './router';
import { parsePublicDatasets } from './public-data';
import { filtersForQuestion } from './question-filters';

it('语音和键盘输入的明确水边、省力偏好同样影响下一次推荐', () => {
  const base = { walk_distance: 'short' as const, prefer_water: false, save_effort: false };
  expect(filtersForQuestion('我今天有點累，想去水邊', base)).toMatchObject({ prefer_water: true, save_effort: true });
  expect(filtersForQuestion('不要去水边', { ...base, prefer_water: true }).prefer_water).toBe(false);
  expect(filtersForQuestion('水边的规定是什么', base)).toEqual(base);
});

it('公共资料区区分空结果和错误响应，拒绝模拟数据与缺少来源的行', () => {
  const attribution = '参赛团队整理';
  expect(parsePublicDatasets({ attribution, datasets: [] }).datasets).toEqual([]);
  const list = {
    id: 'clinics', title: '人用犬伤门诊', area: '余杭', scope: 'published_list',
    record_count: 1, catalog_total: null, fetched_at: '2026-12-07', platform: '部门官网', note: '公开名单',
    source: { name: '名单', provider: '来源单位', url: 'https://example.org/list', date: '2025-12-19' },
    rows: [{ label: '公开机构', value: '机构信息' }],
  };
  expect(parsePublicDatasets({ attribution, datasets: [list] }).datasets[0].record_count).toBe(1);
  for (const invalid of [{ scope: 'simulated' }, { source: {} }, { rows: [{ label: '缺少值' }] }]) {
    expect(() => parsePublicDatasets({ attribution, datasets: [{ ...list, ...invalid }] })).toThrow();
  }
});

describe('parse：mock 全部能解析', () => {
  it('出门前：回答、事实、路线、标签都在', () => {
    const o = parseOutbound(outbound);
    expect(o.reply).toContain('团子');
    expect(o.facts.length).toBe(5);
    expect(o.routes.map((r) => r.id)).toEqual(['route_bailu', 'route_yizhi_outer']);
    expect(o.sample).toBe(true);
    expect(o.facts.find((f) => f.kind === 'crowd')).toMatchObject({ historical: true, simulated: true });
  });

  it('选了水边：整页提醒一定有下水那句', () => {
    const plain = parseOutbound({ reply: '去水边', routes: [], notices: [] }, true);
    expect(plain.notices[0]).toBe(WATER_NOTICE);
    const water = parseOutbound(outboundWater, true);
    expect(water.notices.filter((n) => n.includes(WATER_NOTICE)).length).toBe(1);
  });

  it('水边路线和水边远行卡漏了提醒也会补上', () => {
    const r = parseRoute({ ...routeShore, notices: [] });
    expect(r.notices).toContain(WATER_NOTICE);
    const t = parseTrips({ items: [{ id: 't', name: '溪边', water: true, notices: [] }] });
    expect(t.items[0].notices).toContain(WATER_NOTICE);
    expect(parseRoute(routeBailu).notices).not.toContain(WATER_NOTICE);
  });

  it('出发：卡片按 trigger_at_m 排序，模拟卡带标签', () => {
    const d = parseDeparture({ ...departure, cards: [...departure.cards].reverse() });
    expect(d.cards.map((c) => c.trigger_at_m)).toEqual([0, 300, 550, 800, 1000]);
    expect(d.cards.filter((c) => c.simulated).length).toBe(3);
  });

  it('遛后、路线、远行、录音', () => {
    expect(parseAfter(after).report.highlights.length).toBe(3);
    const r = parseRoute(routeBailu);
    expect(r.path.length).toBeGreaterThan(2);
    expect(r.path_source).toBe('sketch');
    expect(parseTrips(trips).items.every((t) => t.sample)).toBe(true);
    expect(parseAsrText({ text: ' 今天怎么遛？ ' })).toBe('今天怎么遛？');
  });

  it('结构不对时抛 ParseError，坏的子项被丢掉', () => {
    expect(() => parseOutbound(null)).toThrow(ParseError);
    expect(() => parseOutbound({ facts: [] })).toThrow(ParseError);
    expect(() => parseAfter({ report: {} })).toThrow(ParseError);
    expect(() => parseRoute({ path: [[1, 2]], distance_m: 10 })).toThrow(ParseError);
    expect(() => parseRoute({ path: [[1, 2], [3, 4]], distance_m: 0 })).toThrow(ParseError);
    expect(() => parseAsrText({ text: '' })).toThrow(ParseError);
    const o = parseOutbound({ reply: 'x', facts: [{ kind: 'rule' }, { text: '有字' }], routes: [{ name: '没编号' }] });
    expect(o.facts.length).toBe(1);
    expect(o.routes.length).toBe(0);
  });

  it('没有名称的出处不展示', () => {
    expect(parseSources([{ type: 'web' }, { type: 'web', name: '有名字', url: 'https://x' }, 'bad'])).toEqual([
      { type: 'web', name: '有名字', url: 'https://x' },
    ]);
  });
});

describe('幕后面板', () => {
  it('公共数据只算公共数据、高德、规定；出处全收并去重', () => {
    const all = collectSources(outbound);
    expect(all.length).toBe(9);
    const view = deriveBackstage({ step: 'outbound', origin: 'api', fallbackReason: null, ms: 820, data: outbound });
    expect(view.publicData.map((s) => s.text)).toEqual([
      '高德：高德天气·余杭区实况（高德开放平台）',
      '规定：《杭州市限制养犬规定》第十一条（维基文库（2004 年修正本全文））',
      '公共数据：遗址公园游客出入园信息（杭州良渚遗址管理区管委会，2023）',
      '规定：良渚博物院官网提示：遗址公园禁止携带宠物（良渚博物院）',
    ]);
    expect(view.sources.length).toBe(9);
    expect(view.originText).toBe('本机接口，820 毫秒');
  });

  it('mock 时明说没有真调用 Agent；有 tool_calls 就照实列', () => {
    const mock = deriveBackstage({ step: 'outbound', origin: 'mock', fallbackReason: 'not_found', ms: 3, data: outbound });
    expect(mock.tools.map((t) => t.label)).toEqual(['查公共数据', '查路线']);
    expect(mock.toolsAreSample).toBe(true);
    expect(mock.toolNote).toBe('以上是示例，这一步没有真调用 Agent');
    const noTools = deriveBackstage({ step: 'after', origin: 'mock', fallbackReason: null, ms: 1, data: after });
    expect(noTools.toolNote).toBe('示例数据，这一步没有真调用 Agent');
    const unlabeled = deriveBackstage({ step: 'outbound', origin: 'api', fallbackReason: null, ms: 1, data: { tool_calls: [{ name: 'query_routes' }, { bad: 1 }] } });
    expect(unlabeled.tools).toEqual([{ name: 'query_routes', label: '查路线', ok: undefined, ms: undefined }]);
    expect(unlabeled.toolsAreSample).toBe(false);
    expect(mock.originText).toContain('接口还没就绪');
    const pub = deriveBackstage({ step: 'trips', origin: 'mock', fallbackReason: null, ms: 3, data: trips });
    expect(pub.originText).toBe('示例数据（公开版只读 mock）');
    expect(pub.toolNote).toBeNull();
    const live = deriveBackstage({
      step: 'outbound', origin: 'api', fallbackReason: null, ms: 1,
      data: { ...outbound, sample: undefined, tool_calls: [{ name: 'amap_weather', label: '高德天气', ok: true, ms: 120 }] },
    });
    expect(live.tools[0].label).toBe('高德天气');
    expect(live.toolNote).toBeNull();
    const fb = deriveBackstage({ step: 'after', origin: 'api', fallbackReason: null, ms: 1, data: { fallback: true } });
    expect(fb.toolNote).toContain('兜底');
    expect(deriveBackstage({ step: 'departure', origin: 'api', fallbackReason: null, ms: 1, data: {} }).toolNote).toContain('没返回');
  });

  it('模拟、示例、历史统计和示意路线都列出来', () => {
    const labeled = collectLabeled(departure);
    expect(labeled[0]).toEqual({ text: '整份返回', labels: ['示例'] });
    expect(labeled.filter((x) => x.labels.includes('模拟')).length).toBe(3);
    const crowd = collectLabeled(outbound).find((x) => x.text.includes('出入园'));
    expect(crowd?.labels).toEqual(['模拟', '历史统计']);
    expect(collectLabeled(routeBailu).some((x) => x.text.includes('路线形状为示意'))).toBe(true);
    expect(collectLabeled(null)).toEqual([]);
  });
});

describe('格式', () => {
  it('距离、时长、日期、避雷', () => {
    expect(formatDistance(1250)).toBe('1.25 公里');
    expect(formatDistance(800)).toBe('800 米');
    expect(formatDistance(-1)).toBe('—');
    expect(formatMinutes(24.4)).toBe('24 分钟');
    expect(formatMinutes(Number.NaN)).toBe('—');
    expect(formatWalkTime('2026-12-05T19:08:00+08:00')).toBe('12-05 19:08');
    expect(formatWalkTime('乱写')).toBe('乱写');
    expect(avoidText(['large_dogs', 'crowds'])).toBe('大型犬、多狗聚集');
    expect(avoidText([])).toBe('没有特别要避开的');
  });

  it('分享卡的粗时间：只到「周末早上」这一级', () => {
    expect(coarseTime('2026-12-06T08:10:00+08:00')).toBe('周末早上'); // 周日
    expect(coarseTime('2026-12-05T19:08:00+08:00')).toBe('周末晚上'); // 周六
    expect(coarseTime('2026-12-07T15:00:00+08:00')).toBe('工作日下午');
    expect(coarseTime('2026-12-07T12:00:00+08:00')).toBe('工作日中午');
    expect(coarseTime('2026-12-07T02:00:00+08:00')).toBe('工作日深夜');
    expect(coarseTime('坏的')).toBe('某天');
  });
});

describe('路由', () => {
  it('解析和生成互为逆运算', () => {
    expect(parseHash('')).toEqual({ name: 'today' });
    expect(parseHash('#/trips')).toEqual({ name: 'trips' });
    expect(parseHash('#/walk/route_bailu')).toEqual({ name: 'walk', routeId: 'route_bailu' });
    expect(parseHash('#/report/walk_abc')).toEqual({ name: 'report', walkId: 'walk_abc' });
    expect(parseHash('#/walk/../../x')).toBeNull();
    expect(parseHash('#/trips/extra')).toBeNull();
    expect(parseHash('#/nope')).toBeNull();
    for (const r of [{ name: 'me' }, { name: 'walk', routeId: 'route_x' }, { name: 'report', walkId: 'walk_1' }] as const) {
      expect(parseHash(hrefOf(r))).toEqual(r);
    }
  });
});
