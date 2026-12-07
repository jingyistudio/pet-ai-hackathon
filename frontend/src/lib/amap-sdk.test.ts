import { afterEach, describe, expect, it, vi } from 'vitest';
import { amapSearchUrl, areas, matchAreaPoi, readMapConfig } from './amap-sdk';
import { bboxToGcj02 } from '../../../shared/walk/gcj02.js';

const yuhu = areas.find(area => area.id === 'route_yuhu_shore')!;
const point = (lng: number, lat: number) => ({getLng: () => lng, getLat: () => lat});
afterEach(() => { vi.unstubAllGlobals(); });

describe('AMap area preview', () => {
  it('uses the park returned by the SDK rather than a similar shop or a distant namesake', () => {
    expect(matchAreaPoi(yuhu, [
      {name: '玉湖公园宠物用品', location: point(120.10, 30.36)},
      {name: '玉湖公园', location: point(113.8, 22.3)},
      {name: '良渚玉湖公园', location: point(120.11, 30.36)},
    ])).toEqual([120.11, 30.36]);
    expect(matchAreaPoi(yuhu, [{name: '玉湖公园-停车场', location: point(120.10, 30.36)}])).toBeUndefined();
  });

  // 12-07 经本机代理实测：玉湖公园在高德叫「玉湖YOHOO PARK」，玉鸟集只有「BIRLAND玉鸟集」「良渚文化村玉鸟集文艺街区」。
  // 区域边界来自团队 OSM 快照（WGS84），换成高德坐标后做独立核对，防止同名异地。
  const yuhuBounds = bboxToGcj02([120.102, 30.3549, 120.1103, 30.363], 0.0015);
  const yuniaoji = areas.find(area => area.id === 'route_yuniaoji')!;
  const yuniaojiBounds = bboxToGcj02([120.0206, 30.3654, 120.0293, 30.3716], 0.0015);

  it('matches the renamed park inside the team area and skips its parking lot, shop and toilet', () => {
    expect(matchAreaPoi(yuhu, [
      {name: '玉湖YOHOO PARK停车场', type: '交通设施服务;停车场;停车场相关', location: point(120.112005, 30.354021)},
      {name: '玉湖公园书吧', type: '购物服务;专卖店;书店', location: point(120.111275, 30.354725)},
      {name: '玉湖公园公共厕所', type: '公共设施;公共厕所;公共厕所', location: point(120.110419, 30.358889)},
      {name: '玉湖YOHOO PARK', type: '风景名胜;公园广场;公园', location: point(120.110759, 30.355757)},
    ], yuhuBounds)).toEqual([120.110759, 30.355757]);
  });

  it('rejects a same-named park outside the team area even when it is in Yuhang', () => {
    expect(matchAreaPoi(yuhu, [{name: '玉湖YOHOO PARK', type: '风景名胜;公园广场;公园', location: point(120.03, 30.36)}], yuhuBounds)).toBeUndefined();
  });

  it('prefers the Yuniaoji street block over the mall of the same name', () => {
    expect(matchAreaPoi(yuniaoji, [
      {name: 'BIRLAND玉鸟集', type: '购物服务;商场;购物中心', location: point(120.029146, 30.3655)},
      {name: '良渚文化村玉鸟集文艺街区', type: '风景名胜;风景名胜;风景名胜', location: point(120.028918, 30.365935)},
    ], yuniaojiBounds)).toEqual([120.028918, 30.365935]);
  });

  it('links to the named place without exposing the user location or asking for a Web key', () => {
    const url = new URL(amapSearchUrl(yuhu));
    expect(url.origin).toBe('https://uri.amap.com');
    expect([...url.searchParams.keys()].sort()).toEqual(['city', 'keyword', 'src']);
    expect(url.searchParams.get('keyword')).toBe('玉湖公园');
  });

  it('distinguishes an explicitly disabled map from an unavailable or malformed config and can retry', async () => {
    vi.stubGlobal('window', {setTimeout, clearTimeout});
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({enabled: false}))
      .mockResolvedValueOnce(Response.json({enabled: true, key: 'test', serviceHost: 'https://elsewhere.invalid/'}))
      .mockResolvedValueOnce(Response.json({enabled: true, key: 'test', serviceHost: '/_AMapService'}))
      .mockResolvedValueOnce(new Response(null, {status: 404}))
      .mockResolvedValueOnce(new Response(null, {status: 503}));
    vi.stubGlobal('fetch', fetcher);
    const both = await Promise.all([readMapConfig(), readMapConfig()]);
    expect(both).toEqual([{enabled: false}, {enabled: false}]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(readMapConfig()).rejects.toThrow('invalid map config');
    await expect(readMapConfig()).resolves.toMatchObject({enabled: true});
    await expect(readMapConfig()).resolves.toEqual({enabled: false});
    await expect(readMapConfig()).rejects.toThrow('map config unavailable');
  });

  it('retries a script failure, shares one SDK, and requires a fresh page after changing an initialized Key', async () => {
    const {loadStreetSdk, mustReloadMapPage} = await import('./amap-sdk');
    const scripts: {src: string; onerror: () => void; remove(): void}[] = [];
    vi.stubGlobal('window', {location: {origin: 'http://localhost:8792'}, setTimeout, clearTimeout});
    vi.stubGlobal('document', {createElement: () => ({remove() {}}), head: {appendChild: (s: typeof scripts[number]) => scripts.push(s)}});
    const config = {enabled: true as const, key: 'test', serviceHost: '/_AMapService'};
    const failed = loadStreetSdk(config);
    scripts[0].onerror();
    await expect(failed).rejects.toThrow();
    expect(mustReloadMapPage()).toBe(false);
    const retry = loadStreetSdk(config);
    expect(loadStreetSdk(config)).toBe(retry);
    expect(scripts).toHaveLength(2);
    const callback = new URL(scripts[1].src).searchParams.get('callback')!;
    const sdk = {Map: class {}};
    Reflect.set(window, 'AMap', sdk);
    Reflect.get(window, callback)();
    await expect(retry).resolves.toBe(sdk);
    expect(mustReloadMapPage()).toBe(true);
    await expect(loadStreetSdk({...config, key: 'rotated'})).rejects.toThrow('refresh page');
  });
});

describe('地图只看需要的地方', () => {
  it('可拖动范围是团队区域外接框四周放宽约 1 公里；没有区域时用良渚粗框', async () => {
    const { regionBounds, LIANGZHU_BOUNDS } = await import('./amap-sdk');
    const bounds = regionBounds([[120.02, 30.36, 120.03, 30.37], [119.98, 30.38, 119.99, 30.39]]);
    expect(bounds.map(n => +n.toFixed(4))).toEqual([119.97, 30.35, 120.04, 30.4]);
    expect(regionBounds([])).toEqual(LIANGZHU_BOUNDS);
  });
});
