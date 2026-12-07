import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { pathUntil, pointAtFraction } from '../../../shared/walk/playback.js';
import { bboxToGcj02, wgs84ToGcj02 } from '../../../shared/walk/gcj02.js';
import { pathLength } from '../../../shared/walk/track.js';
import { amapSearchUrl, areas, findArea, liangzhuViewport, loadStreetSdk, MAP_ZOOMS, mustReloadMapPage, readMapConfig, regionBounds,
  type GcjBounds, type MapConfig, type StreetMap, type StreetSdk } from '../lib/amap-sdk';
import { requestAmapWalk } from '../lib/amap-walk';
import { useGeographicMap } from '../lib/geography';
import type { LngLat } from '../lib/types';
import { Icon } from './Icon';
import { mascotUrl } from './bits';
import { avatarElement, stickerElement } from './amap-stickers';
import { fogCorridorPx, sampleSpots } from '../lib/map-fog';
import './amap-walk-map.css';

interface Props {
  view: 'today' | 'overview' | 'walk' | 'detail' | 'report' | 'share';
  routeId?: string;
  litIds?: ReadonlySet<string>;
  progress?: number;
  height?: number;
  trimMeters?: number;
  expectedVersion?: string;
  offlinePreview?: ReactNode;
  /** 定位记录的实走轨迹，WGS84；画到高德上前换成 GCJ-02 */
  track?: LngLat[];
  /** 当前定位，WGS84 */
  live?: LngLat;
}

type Active = {sdk: StreetSdk; map: StreetMap; config: Extract<MapConfig, {enabled: true}>};
type LoadState = {kind: 'loading' | 'disabled' | 'failed'} | ({kind: 'ready'} & Active);
type Marker = InstanceType<StreetSdk['Marker']>;
type Line = InstanceType<StreetSdk['Polyline']>;

/** 团队区域边界放宽约 150 米，用来核对高德地点不是同名异地 */
const AREA_MARGIN = 0.0015;
const ROUTE_STYLE = { strokeColor: '#4B2E1F', strokeWeight: 6, isOutline: true, outlineColor: '#FFFCF5', borderWeight: 2, lineJoin: 'round', lineCap: 'round' };

function label(text: string, extra = '') {
  const element = document.createElement('span');
  element.className = 'liuliu-amap-marker' + (extra ? ' ' + extra : '');
  element.textContent = text;
  return element;
}

const metres = (m: number) => Math.round(m).toLocaleString('zh-CN') + ' 米';

export function AmapWalkMap({ view, routeId, height, progress, offlinePreview, litIds, track, live }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [load, setLoad] = useState<LoadState>({kind: 'loading'});
  const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState('');
  const [detail, setDetail] = useState('');
  const [path, setPath] = useState<LngLat[]>();
  const dogMarker = useRef<Marker | null>(null);
  const areaId = view === 'overview' ? selection : routeId;
  const area = areas.find(item => item.id === areaId);
  const [layerAttempt, setLayerAttempt] = useState(0);
  const [canRetryLayer, setCanRetryLayer] = useState(false);
  const { map: geo } = useGeographicMap();
  /** 雾层要擦清的路线（GCJ-02）和重画函数 */
  const clearPaths = useRef<LngLat[][]>([]);
  const redrawFog = useRef<(() => void) | null>(null);
  const strokeOnFog = useRef(false);
  /** 模拟回放已点亮路段（GCJ-02）与实走轨迹，在雾层上动态擦清并画亮紫色轨迹 */
  const replayCorridor = useRef<LngLat[]>([]);
  const fogTrack = useRef<LngLat[]>([]);

  /** 团队 OSM 步道（WGS84）和区域边界，换成高德坐标 */
  const team = useMemo(() => {
    const routes = new Map<string, { gcj: LngLat[]; lengthM: number; eligible: boolean }>();
    const bounds = new Map<string, GcjBounds>();
    for (const f of geo?.features ?? []) {
      if (f.properties.layer !== 'route' || f.geometry.type !== 'LineString' || !f.properties.route_id) continue;
      const wgs = f.geometry.coordinates;
      routes.set(f.properties.route_id, { gcj: wgs.map(p => wgs84ToGcj02(p) as LngLat), lengthM: pathLength(wgs), eligible: f.properties.recommendation_eligible !== false });
    }
    for (const [id, a] of Object.entries(geo?.areas ?? {})) bounds.set(id, bboxToGcj02(a.bbox, AREA_MARGIN) as GcjBounds);
    return { routes, bounds, ready: !!geo };
  }, [geo]);

  useEffect(() => {
    const controller = new AbortController();
    let map: StreetMap | undefined;
    let timer: number | undefined;
    let ready: (() => void) | undefined;
    let failed: (() => void) | undefined;
    setLoad({kind: 'loading'});
    async function start() {
      try {
        const config = await readMapConfig();
        if (controller.signal.aborted) return;
        if (!config.enabled) { setLoad({kind: 'disabled'}); return; }
        const sdk = await loadStreetSdk(config);
        if (controller.signal.aborted || !host.current) return;
        const activeMap = new sdk.Map(host.current, {
          viewMode: '2D', zoom: 12, center: liangzhuViewport, resizeEnable: true,
          features: ['bg', 'road', 'building'], mapStyle: config.mapStyle || 'amap://styles/fresh',
          keyboardEnable: true, showIndoorMap: false, rotateEnable: false, zooms: MAP_ZOOMS,
        });
        map = activeMap;
        ready = () => {
          if (controller.signal.aborted) return;
          window.clearTimeout(timer);
          activeMap.off('complete', ready!);
          // 比例尺和缩放按钮：插件加载失败不影响地图本身
          try {
            sdk.plugin(['AMap.Scale', 'AMap.ToolBar'], () => {
              if (controller.signal.aborted || !sdk.Scale || !sdk.ToolBar) return;
              activeMap.addControl?.(new sdk.Scale());
              activeMap.addControl?.(new sdk.ToolBar({position: 'RB', offset: [10, 56]}));
            });
          } catch { /* 控件可选 */ }
          // 「走到才亮」雾层：单独一块画布，铺白雾，沿推荐路线和走过的路线擦出柔边清晰带；平移缩放时重画
          try {
            if (sdk.CustomLayer && activeMap.lngLatToContainer && activeMap.add) {
              const canvas = document.createElement('canvas');
              canvas.className = 'liuliu-fog';
              const draw = () => {
                const w = host.current?.clientWidth ?? 0, h = host.current?.clientHeight ?? 0;
                const ctx = canvas.getContext('2d');
                if (!w || !h || !ctx) return;
                const dpr = window.devicePixelRatio || 1;
                if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
                  canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
                }
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                ctx.clearRect(0, 0, w, h);
                ctx.globalCompositeOperation = 'source-over';
                ctx.fillStyle = 'rgba(241, 245, 236, 0.64)';
                ctx.fillRect(0, 0, w, h);
                ctx.globalCompositeOperation = 'destination-out';
                const width = fogCorridorPx(activeMap.getResolution?.() ?? Number.NaN);
                Object.assign(ctx, { lineCap: 'round', lineJoin: 'round', lineWidth: width, strokeStyle: '#000', shadowColor: '#000', shadowBlur: width * 0.6 });
                for (const line of [...clearPaths.current, replayCorridor.current, fogTrack.current]) {
                  if (line.length < 2) continue;
                  ctx.beginPath();
                  line.forEach((point, i) => {
                    const px = activeMap.lngLatToContainer!(point);
                    const x = px.x ?? px.getX?.() ?? 0, y = px.y ?? px.getY?.() ?? 0;
                    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
                  });
                  ctx.stroke();
                }
                ctx.globalCompositeOperation = 'source-over';
                ctx.shadowBlur = 0;
                const strokeLine = (line: LngLat[]) => {
                  ctx.beginPath();
                  line.forEach((point, i) => {
                    const px = activeMap.lngLatToContainer!(point);
                    const x = px.x ?? px.getX?.() ?? 0, y = px.y ?? px.getY?.() ?? 0;
                    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
                  });
                  ctx.stroke();
                };
                if (strokeOnFog.current) {
                  for (const [color, lineWidth] of [['#FFFCF5', 12], ['#7B5CE0', 6.5]] as const) {
                    Object.assign(ctx, { strokeStyle: color, lineWidth, lineCap: 'round', lineJoin: 'round' });
                    for (const line of clearPaths.current) strokeLine(line);
                  }
                }
                if (replayCorridor.current.length > 1) {
                  for (const [color, lineWidth] of [['#FFFFFF', 11], ['#7B5CE0', 6.5]] as const) {
                    Object.assign(ctx, { strokeStyle: color, lineWidth, lineCap: 'round', lineJoin: 'round' });
                    strokeLine(replayCorridor.current);
                  }
                }
                if (fogTrack.current.length > 1) {
                  for (const [color, lineWidth] of [['#FFFCF5', 11], ['#7B5CE0', 6]] as const) {
                    Object.assign(ctx, { strokeStyle: color, lineWidth, lineCap: 'round', lineJoin: 'round' });
                    strokeLine(fogTrack.current);
                  }
                }
              };
              const fog = new sdk.CustomLayer(canvas, {zIndex: 12, alwaysRender: true, zooms: MAP_ZOOMS});
              fog.render = draw;
              activeMap.add(fog);
              redrawFog.current = draw;
            }
          } catch { /* 没有自定义图层时不画雾 */ }
          setLoad({kind: 'ready', sdk, map: activeMap, config});
        };
        failed = () => {
          if (controller.signal.aborted) return;
          window.clearTimeout(timer);
          activeMap.off('complete', ready!);
          setLoad({kind: 'failed'});
        };
        timer = window.setTimeout(failed, 15000);
        activeMap.on('complete', ready);
        activeMap.on('error', failed);
      } catch {
        if (!controller.signal.aborted) setLoad({kind: 'failed'});
      }
    }
    void start();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      if (map && ready && failed) { map.off('complete', ready); map.off('error', failed); }
      map?.destroy();
    };
  }, [attempt]);

  useEffect(() => {
    // 团队地图数据（/api/map-data）没到时照常画地点；数据到了 team 变化，再补画步道
    if (load.kind !== 'ready') return;
    const {sdk, map, config} = load;
    const controller = new AbortController();
    const {signal} = controller;
    const overlays: {setMap(map: StreetMap | null): void}[] = [];
    setPath(undefined);
    setDetail('');
    setCanRetryLayer(false);
    // 只看需要的地方：拖动范围限制在团队几处区域四周约 1 公里内，范围外的精细瓦片不会被请求
    try {
      const [w, s, e, n] = regionBounds(team.bounds.values());
      if (sdk.Bounds && map.setLimitBounds) map.setLimitBounds(new sdk.Bounds([w, s], [e, n]));
    } catch { /* 旧版 SDK 没有这个方法时不限制 */ }
    map.setZoomAndCenter(12, liangzhuViewport, true);
    const mark = (position: LngLat, text: string, extra = '') => {
      overlays.push(new sdk.Marker({position, content: label(text, extra), map, anchor: 'bottom-center', title: text}));
    };
    const drawTeamRoute = (id: string, dashed = false) => {
      const route = team.routes.get(id);
      if (!route) return undefined;
      overlays.push(new sdk.Polyline({map, path: route.gcj, ...ROUTE_STYLE,
        ...(dashed ? {strokeColor: '#8D8777', strokeWeight: 4, strokeStyle: 'dashed', strokeDasharray: [8, 6]} : {})}));
      return route;
    };
    const sticker = (position: LngLat, element: HTMLElement, title: string, anchor = 'bottom-center') => {
      overlays.push(new sdk.Marker({position, content: element, map, anchor, title}));
    };
    const focusView = view === 'today' || view === 'detail' || view === 'walk';
    /** 总览用名称胶囊；单个区域时把找到的地点画成水碗贴纸：走过是「已解锁」，没走过是「走到就解锁」 */
    const showArea = async (item: typeof areas[number], focus: boolean) => {
      const position = await findArea(sdk, item, signal, team.bounds.get(item.id));
      if (!position || signal.aborted) return false;
      if (focusView) {
        const lit = litIds?.has(item.id) ?? false;
        sticker(position, stickerElement('bowl', `${item.name} · ${lit ? '已解锁' : '走到就解锁'}`, lit ? 'lilac' : 'cream'), item.name);
      } else mark(position, item.name);
      if (focus) map.setZoomAndCenter(16, position, true);
      return true;
    };
    // 雾里要擦清的路线：今天推荐的这条和走过的路线
    const setClear = (paths: LngLat[][]) => { clearPaths.current = paths; strokeOnFog.current = true; redrawFog.current?.(); };
    const litPaths = [...team.routes.entries()].filter(([id]) => litIds?.has(id)).map(([, r]) => r.gcj);
    setClear(litPaths);
    async function renderArea() {
      if (!area) {
        if (view === 'overview') {
          for (const id of team.routes.keys()) drawTeamRoute(id, !litIds?.has(id));
          // 依次检索，不一次并发四个请求
          const found: boolean[] = [];
          for (const item of areas) {
            if (signal.aborted) return;
            found.push(await showArea(item, false));
          }
          if (signal.aborted) return;
          if (overlays.length) map.setFitView(overlays, true, [60, 32, 40, 32], 15);
          setDetail(found.some(value => !value) ? '部分地点暂未找到 · 步道来自团队 OSM' : '团队步道 · OSM（已转高德坐标）');
          setCanRetryLayer(found.some(value => !value));
        }
        return;
      }
      const endpoints = config.walkingRoutes?.[area.id];
      let walkFailed = false;
      if (endpoints) {
        map.setZoomAndCenter(16, endpoints.origin, true);
        try {
          const walk = await requestAmapWalk(sdk, endpoints, signal);
          if (signal.aborted) return;
          overlays.push(new sdk.Polyline({map, path: walk.path, ...ROUTE_STYLE}));
          mark(walk.path[0], '起点');
          mark(walk.path[walk.path.length - 1], '终点');
          map.setFitView(overlays, true, [52, 32, 48, 32], 17);
          setPath(walk.path);
          setDetail('高德步行规划 · ' + metres(walk.distanceM));
          return;
        } catch {
          if (signal.aborted) return;
          walkFailed = true;
        }
      }
      const route = drawTeamRoute(area.id);
      if (route) {
        setClear(view === 'walk' ? litPaths : [route.gcj, ...litPaths]);
        sticker(route.gcj[0], stickerElement('flag', '出发', 'violet'), '出发');
        if (view === 'today' || view === 'walk') {
          if (view === 'today') sticker(pointAtFraction(route.gcj, 0.62) as LngLat, avatarElement(mascotUrl, '这只狗今天的路线'), '这只狗今天的路线', 'center');
          sticker(pointAtFraction(route.gcj, 0.42) as LngLat, stickerElement('bowl', '水碗 · 已解锁', 'unlocked'), '水碗 · 已解锁');
          for (const spot of sampleSpots(route.gcj)) {
            const lbl = spot.kind === 'cup' ? '咖啡馆 · 待探索' : spot.kind === 'chest' ? '宝箱 · 待探索' : spot.label;
            sticker(spot.at, stickerElement(spot.kind, lbl, 'cream'), lbl);
          }
        }
        setPath(route.gcj);
        map.setFitView(overlays, true, [56, 32, 64, 32], 17);
      }
      const found = await showArea(area, !route);
      if (signal.aborted) return;
      if (route) map.setFitView(overlays, true, [56, 32, 64, 32], 17);
      const teamText = route ? `${area.name} · 团队步道 ${metres(route.lengthM)}（OSM，已转高德坐标）${found ? '' : ' · 地点检索未命中'}${route.eligible ? '' : ' · 仅供查看'}` : '';
      const placeText = found ? '区域地图 · 步行线待核' : '良渚区域 · 暂未找到该地点';
      setDetail(walkFailed ? '步行规划暂不可用' + (route ? ' · 改显示' + teamText : '') : route ? teamText : placeText);
      setCanRetryLayer(!found || walkFailed);
    }
    void renderArea().catch(() => {
      if (!signal.aborted) { setDetail('地点暂未加载'); setCanRetryLayer(true); }
    });
    return () => {
      controller.abort();
      overlays.forEach(overlay => overlay.setMap(null));
      clearPaths.current = [];
      redrawFog.current?.();
    };
  }, [load, area, view, layerAttempt, team, litIds]);

  const showSimulatedDog = view === 'walk' && progress !== undefined && !track;
  useEffect(() => {
    if (load.kind !== 'ready' || !path || !showSimulatedDog) return;
    const element = avatarElement(mascotUrl, '模拟散步进度');
    const marker = new load.sdk.Marker({position: path[0], content: element, map: load.map,
      anchor: 'center', title: '模拟散步进度'});
    dogMarker.current = marker;
    return () => { marker.setMap(null); dogMarker.current = null; };
  }, [load, path, showSimulatedDog]);
  useEffect(() => {
    replayCorridor.current = path && progress !== undefined ? (pathUntil(path, Math.max(0, Math.min(1, progress))) as LngLat[]) : [];
    redrawFog.current?.();
    if (dogMarker.current && path && progress !== undefined) {
      dogMarker.current.setPosition(pointAtFraction(path, Math.max(0, Math.min(1, progress))));
    }
  }, [path, progress, showSimulatedDog]);

  // 实走轨迹和当前位置：只在本机画，不上传
  const trackLine = useRef<Line | null>(null);
  const liveMarker = useRef<Marker | null>(null);
  const hasTrack = !!track;
  useEffect(() => {
    if (load.kind !== 'ready' || !hasTrack) return;
    const line = new load.sdk.Polyline({map: load.map, path: [], strokeColor: '#C38738', strokeWeight: 6,
      isOutline: true, outlineColor: '#FFFCF5', borderWeight: 2, lineJoin: 'round', lineCap: 'round'});
    const element = document.createElement('span');
    element.className = 'liuliu-amap-live';
    element.setAttribute('aria-label', '当前定位');
    const marker = new load.sdk.Marker({position: liangzhuViewport, content: element, map: load.map, anchor: 'center', title: '当前定位'});
    marker.setMap(null);
    trackLine.current = line;
    liveMarker.current = marker;
    return () => { line.setMap(null); marker.setMap(null); trackLine.current = null; liveMarker.current = null; };
  }, [load, hasTrack]);
  useEffect(() => {
    if (load.kind !== 'ready') return;
    if (trackLine.current && track) trackLine.current.setPath?.(track.map(p => wgs84ToGcj02(p) as LngLat));
    fogTrack.current = track ? track.map(p => wgs84ToGcj02(p) as LngLat) : [];
    redrawFog.current?.();
    if (liveMarker.current) {
      if (live) {
        const at = wgs84ToGcj02(live) as LngLat;
        liveMarker.current.setPosition(at);
        liveMarker.current.setMap(load.map);
        // 记录时地图跟着人走：第一下放大到 17 级，之后中心跟随当前位置
        if (track && track.length <= 1) load.map.setZoomAndCenter(17, at, true);
        else if (track) load.map.setCenter?.(at, true);
      } else liveMarker.current.setMap(null);
    }
  }, [load, track, live]);

  const external = <a className="liuliu-amap-link" href={amapSearchUrl(area)} target="_blank" rel="noreferrer">在高德查看 ↗</a>;
  const retryMap = () => {
    // The global JS SDK cannot safely switch credentials in place while other maps are mounted.
    if (load.kind === 'failed' && mustReloadMapPage()) window.location.reload();
    else setAttempt(n => n + 1);
  };
  const retry = <button type="button" className="liuliu-amap-link" onClick={retryMap}>重新加载</button>;
  return <section aria-label="散步地图" className="liuliu-amap" style={height ? {height} : undefined}
    data-map-source={load.kind === 'ready' ? 'amap' : undefined} data-amap-state={load.kind} data-map-view={view}
    data-team-route={path && !track ? 'drawn' : undefined}>
    <div ref={host} className="liuliu-amap-canvas" aria-label="高德道路地图" tabIndex={load.kind === 'ready' ? 0 : -1}
      aria-hidden={load.kind !== 'ready'} />
    {load.kind === 'disabled' && offlinePreview ? <>
      <div className="liuliu-offline-map">{offlinePreview}</div>
      <div className="liuliu-amap-footer"><span>高德待配置</span><div>{retry}{external}</div></div>
    </> : load.kind !== 'ready' ? <div className="liuliu-amap-status" role="status">
      <Icon name="route" />
      <p>{load.kind === 'loading' ? '正在载入高德地图…' : load.kind === 'disabled' ? '高德地图待配置' : '高德地图暂时无法加载'}</p>
      {load.kind !== 'loading' && <div>{retry}{external}</div>}
    </div> : <>
      {view === 'overview' && <select aria-label="查看地图区域" className="liuliu-amap-select"
        value={selection} onChange={event => setSelection(event.target.value)}>
        <option value="">良渚 · 全部区域</option>
        {areas.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}
      {detail && <div className="liuliu-amap-info" role="status">
        <span>{detail}</span>
        {canRetryLayer && <button type="button" onClick={() => setLayerAttempt(n => n + 1)}>重试</button>}
      </div>}
    </>}
  </section>;
}
