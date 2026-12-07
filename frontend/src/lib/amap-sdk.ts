import type { AmapWalkingSdk, AmapWalkEndpoints } from './amap-walk';
import type { LngLat } from './types';

export type MapConfig =
  | { enabled: false }
  | { enabled: true; key: string; serviceHost: string; mapStyle?: string; walkingRoutes?: Record<string, AmapWalkEndpoints> };

interface Overlay {
  setMap(map: StreetMap | null): void;
}

export interface StreetMap {
  addControl?(control: unknown): void;
  setLimitBounds?(bounds: unknown): void;
  setCenter?(position: LngLat, immediately?: boolean): void;
  add?(layer: unknown): void;
  lngLatToContainer?(point: LngLat): { x?: number; y?: number; getX?(): number; getY?(): number };
  /** 当前比例尺，米/像素 */
  getResolution?(): number;
  on(event: string, handler: () => void): void;
  off(event: string, handler: () => void): void;
  destroy(): void;
  setZoomAndCenter(zoom: number, position: LngLat, immediately?: boolean): void;
  setFitView(overlays: Overlay[], immediately: boolean, padding: number[], maxZoom: number): void;
}

interface Poi {
  name?: string;
  /** 高德分类，形如「风景名胜;公园广场;公园」 */
  type?: string;
  location?: { getLng(): number; getLat(): number };
}

/** [西, 南, 东, 北]，GCJ-02 */
export type GcjBounds = [number, number, number, number];

export interface StreetSdk extends Omit<AmapWalkingSdk, 'plugin'> {
  plugin(name: string | string[], ready: () => void): void;
  Map: new (container: HTMLElement, options: {
    center: LngLat; zoom: number; viewMode: '2D'; features: string[]; mapStyle: string;
    resizeEnable: boolean; keyboardEnable: boolean; showIndoorMap: boolean; rotateEnable: boolean;
    zooms?: [number, number];
  }) => StreetMap;
  Bounds?: new (southWest: LngLat, northEast: LngLat) => unknown;
  CustomLayer?: new (canvas: HTMLCanvasElement, options: {zIndex: number; alwaysRender: boolean; zooms: [number, number]}) => { render?: () => void };
  Marker: new (options: { position: LngLat; content: HTMLElement; anchor: string; title: string; map: StreetMap }) =>
    Overlay & { setPosition(position: LngLat): void };
  Polyline: new (options: {
    map: StreetMap; path: LngLat[]; strokeColor: string; strokeWeight: number;
    isOutline: boolean; outlineColor: string; borderWeight: number; lineJoin: string; lineCap: string;
    strokeStyle?: 'solid' | 'dashed'; strokeDasharray?: number[];
  }) => Overlay & { setPath?(path: LngLat[]): void };
  Scale?: new () => unknown;
  ToolBar?: new (options: {position: string; offset: [number, number]}) => unknown;
  PlaceSearch: new (options: {city: string; citylimit: boolean; pageSize: number}) => {
    search(query: string, cb: (status: string, result: {poiList?: {pois?: Poi[]}} | string) => void): void;
  };
}

declare global {
  interface Window {
    AMap?: StreetSdk;
    _AMapSecurityConfig?: {serviceHost: string};
  }
}

// aliases[0] 是发给高德的检索词（后端代理只放行这四个）；core 是高德改名后仍会出现的核心字样，
// 只在团队区域边界内才按 core 认（12-07 实测：玉湖公园现名「玉湖YOHOO PARK」，玉鸟集是「良渚文化村玉鸟集文艺街区」）。
export const areas = [
  { id: 'route_bailu', name: '白鹭公园', aliases: ['白鹭公园', '良渚文化村白鹭公园'], core: ['白鹭公园'] },
  { id: 'route_yuniaoji', name: '玉鸟集', aliases: ['玉鸟集', '良渚玉鸟集', '良渚文化村玉鸟集'], core: ['玉鸟集'] },
  { id: 'route_yizhi_outer', name: '遗址公园南侧', aliases: ['良渚古城遗址公园南访客中心', '良渚古城遗址公园南门访客中心', '良渚古城遗址公园南入口'], core: ['南访客中心', '南入口游客中心'] },
  { id: 'route_yuhu_shore', name: '玉湖公园', aliases: ['玉湖公园', '良渚玉湖公园'], core: ['玉湖'] },
] as const;

/** 不当作「这个地方」的设施和商铺 */
const NOT_THE_PLACE = /停车|厕所|卫生间|充电|洗车|出入口|讲解厅|自助服务|宠物用品|书吧|喷泉|起降场|住宅|小区/;
const NOT_THE_PLACE_TYPE = /停车场|公共厕所|住宅区|专卖店|汽车服务/;
/** 景点、公园、访客中心这类类型优先 */
const PLACE_TYPE = /风景名胜|公园广场|信息咨询中心|生活服务场所/;
export type WalkArea = typeof areas[number];

// A deliberately coarse starting viewport, never used as a facility, entrance or user's location.
// All detailed markers are resolved live through AMap.PlaceSearch in Yuhang.
export const liangzhuViewport: LngLat = [120.05, 30.37];

export function amapSearchUrl(area?: WalkArea) {
  const url = new URL('https://uri.amap.com/search');
  url.search = new URLSearchParams({ keyword: area?.aliases[0] ?? '良渚', city: '杭州市', src: 'liuliu' }).toString();
  return url.href;
}

let configRequest: Promise<MapConfig> | undefined;
export function readMapConfig(): Promise<MapConfig> {
  configRequest ??= (async () => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 9000);
    try {
      const response = await fetch('/api/amap/config', { signal: controller.signal, cache: 'no-store' });
      // Builds can be served by an older local backend with no AMap adapter.
      if (response.status === 404) return {enabled: false};
      if (!response.ok) throw new Error('map config unavailable');
      const config: MapConfig = await response.json();
      if (config?.enabled === false) return config;
      if (config?.enabled !== true || !config.key || config.serviceHost !== '/_AMapService') throw new Error('invalid map config');
      return config;
    } finally {
      window.clearTimeout(timeout);
      configRequest = undefined;
    }
  })();
  return configRequest;
}

let sdkPromise: Promise<StreetSdk> | undefined;
let scriptAttempt = 0;
let sdkKey = '';
let sdkInitialized = false;
export function mustReloadMapPage() { return sdkInitialized; }

export function loadStreetSdk(config: Extract<MapConfig, {enabled: true}>): Promise<StreetSdk> {
  if (sdkPromise) {
    if (sdkKey !== config.key) return Promise.reject(new Error('JS key changed; refresh page'));
    return sdkPromise;
  }
  sdkKey = config.key;
  window._AMapSecurityConfig = {serviceHost: new URL(config.serviceHost, window.location.origin).href};
  const script = document.createElement('script');
  script.async = true;
  const callback = `liuliuAmapReady${++scriptAttempt}`;
  const url = new URL('https://webapi.amap.com/maps');
  url.search = new URLSearchParams({v: '2.0', key: config.key, callback}).toString();
  script.src = url.href;
  sdkPromise = new Promise<StreetSdk>((resolve, reject) => {
    const fail = () => {
      cleanup();
      script.remove();
      reject(new Error('map SDK unavailable'));
    };
    const timer = window.setTimeout(fail, 16000);
    const cleanup = () => {
      window.clearTimeout(timer);
      script.onerror = null;
      Reflect.deleteProperty(window, callback);
    };
    Reflect.set(window, callback, () => {
      if (!window.AMap?.Map) return fail();
      cleanup();
      sdkInitialized = true;
      resolve(window.AMap);
    });
    script.onerror = fail;
    document.head.appendChild(script);
  }).catch(error => {
    sdkPromise = undefined;
    throw error;
  });
  return sdkPromise;
}

/** 良渚—瓶窑一带的粗范围：没有团队区域边界时用它挡掉同名异地，也是地图可拖动范围的兜底 */
export const LIANGZHU_BOUNDS: GcjBounds = [119.94, 30.32, 120.15, 30.43];

/** 地图只看良渚这几处：缩放 12–19 级 */
export const MAP_ZOOMS: [number, number] = [12, 19];

/** 团队各区域外接框合并后四周放宽 margin 度（0.01° 约 1 公里），作为地图可拖动范围 */
export function regionBounds(areaBounds: Iterable<GcjBounds>, margin = 0.01): GcjBounds {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [aw, as, ae, an] of areaBounds) { w = Math.min(w, aw); s = Math.min(s, as); e = Math.max(e, ae); n = Math.max(n, an); }
  return Number.isFinite(w) ? [w - margin, s - margin, e + margin, n + margin] : LIANGZHU_BOUNDS;
}

function poiPoint(poi: Poi): LngLat | undefined {
  const point = poi.location;
  if (!point || typeof point.getLng !== 'function' || typeof point.getLat !== 'function') return;
  const lng = point.getLng(), lat = point.getLat();
  return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : undefined;
}

const inside = ([lng, lat]: LngLat, [w, s, e, n]: GcjBounds) => lng >= w && lng <= e && lat >= s && lat <= n;

/**
 * 从高德返回里挑出「这个地方」：先认名称与别名完全一致的；没有时，只在团队区域边界（bounds）内
 * 按核心字样认，并跳过停车场、厕所、商铺。没给 bounds 时只认别名，范围用良渚粗框。
 */
export function matchAreaPoi(area: WalkArea, pois: Poi[], bounds?: GcjBounds): LngLat | undefined {
  const scope = bounds ?? LIANGZHU_BOUNDS;
  const candidates = pois.flatMap(poi => {
    const point = poiPoint(poi);
    const name = poi.name?.replace(/[\s·\-（）()]/g, '') ?? '';
    if (!point || !name || !inside(point, scope)) return [];
    return [{ point, name, type: poi.type ?? '' }];
  });
  const exact = candidates.find(c => (area.aliases as readonly string[]).includes(c.name));
  if (exact) return exact.point;
  if (!bounds) return;
  const named = candidates.filter(c => area.core.some(token => c.name.includes(token)) &&
    !NOT_THE_PLACE.test(c.name) && !NOT_THE_PLACE_TYPE.test(c.type));
  return (named.find(c => PLACE_TYPE.test(c.type)) ?? named[0])?.point;
}

/** 找到过的地点在本次打开页面期间记住，切区域、回到总览不重复请求高德（避免撞上每秒请求上限）；没找到的不记，可重试 */
const foundAreas = new Map<string, LngLat>();

/** Only keep POI positions for the current map. Searching never asks for the user's position. */
export function findArea(sdk: StreetSdk, area: WalkArea, signal: AbortSignal, bounds?: GcjBounds): Promise<LngLat | undefined> {
  const known = foundAreas.get(area.id + (bounds ? '@team' : ''));
  if (known) return Promise.resolve(known);
  return new Promise<LngLat | undefined>(resolve => {
    let done = false;
    const finish = (point?: LngLat) => {
      if (done) return;
      done = true;
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      resolve(point);
    };
    const cancel = () => finish();
    const timeout = window.setTimeout(cancel, 9500);
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, {once: true});
    sdk.plugin('AMap.PlaceSearch', () => {
      if (done) return;
      try {
        const search = new sdk.PlaceSearch({city: '330110', citylimit: true, pageSize: 8});
        search.search(area.aliases[0], (status, result) => {
          if (!done) finish(status === 'complete' && typeof result === 'object' && result ?
            matchAreaPoi(area, result.poiList?.pois ?? [], bounds) : undefined);
        });
      } catch { finish(); }
    });
  }).then(point => {
    if (point) foundAreas.set(area.id + (bounds ? '@team' : ''), point);
    return point;
  });
}
