import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pathUntil, pointAtFraction } from '../../../shared/walk/playback.js';
import mascot from '../assets/mascot-v1-720.jpg';
import { ExplorationVeil } from './ExplorationVeil';
import { BowlSticker, ChestSticker, CupSticker, FlagSticker, Pill } from './MapArt';
import { sharedOutline, useGeographicMap, type Geometry, type MapFeature } from '../lib/geography';
import { AmapWalkMap } from './AmapWalkMap';
import type { LngLat } from '../lib/types';

type XY = [number, number];
type Project = (p: LngLat) => XY;
type View = 'today' | 'overview' | 'walk' | 'detail' | 'report' | 'share';
type RouteFeature = MapFeature & { geometry: { type: 'LineString'; coordinates: LngLat[] } };
interface Props {
  routeId?: string;
  litIds?: ReadonlySet<string>;
  view: View;
  progress?: number;
  height?: number;
  trimMeters?: number;
  expectedVersion?: string;
  /** 定位记录的实走轨迹（WGS84），只在本机显示 */
  track?: LngLat[];
  /** 当前定位（WGS84） */
  live?: LngLat;
}

const palette = { green: '#DBE8CD', water: '#BCDDE1', building: '#E9E4D9', road: '#FFFDF5', route: '#503626' };
const drawLine = (p: XY[]) => p.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join(' ');
const isRoute = (f: MapFeature): f is RouteFeature => f.properties.layer === 'route' && f.geometry.type === 'LineString';

function parts(geometry: Geometry): LngLat[][] {
  switch (geometry.type) {
    case 'Point': return [[geometry.coordinates]];
    case 'LineString': return [geometry.coordinates];
    case 'MultiLineString':
    case 'Polygon': return geometry.coordinates;
    case 'MultiPolygon': return geometry.coordinates.flat();
  }
}

function bounds(segments: LngLat[][]) {
  let west = Infinity, east = -Infinity, north = -Infinity, south = Infinity;
  for (const points of segments) for (const [lng, lat] of points) {
    west = Math.min(west, lng); east = Math.max(east, lng);
    north = Math.max(north, lat); south = Math.min(south, lat);
  }
  return { west, east, north, south };
}

function projection(paths: LngLat[][], width: number, height: number, view: View) {
  const { west, east, north, south } = bounds(paths);
  const lng = (east + west) / 2, lat = (north + south) / 2;
  const k = Math.cos(lat * Math.PI / 180);
  const margin = view === 'today' ? 42 : 24;
  const top = view === 'today' ? 52 : 8, bottom = 20;
  const scale = Math.min((width - 2 * margin) / Math.max(0.00085, (east - west) * k),
    (height - top - bottom - 2 * margin) / Math.max(0.00085, north - south));
  const project: Project = ([x, y]) => [width / 2 + (x - lng) * k * scale,
    (height + top - bottom) / 2 - (y - lat) * scale];
  return project;
}

const Basemap = memo(function Basemap({ features, project, width, height, showNames }: {
  features: MapFeature[]; project: Project; width: number; height: number; showNames: boolean;
}) {
  const drawn: { feature: MapFeature; d: string; area: boolean; point: XY; key: string; osm?: string | number }[] = [];
  for (const feature of features) {
    const { geometry, properties: p } = feature;
    if (!['building', 'road', 'green', 'water', 'place'].includes(p.layer)) continue;
    const segments = parts(geometry);
    const { west, east, north, south } = bounds(segments);
    const [left, top] = project([west, north]), [right, bottom] = project([east, south]);
    if (left > width + 12 || right < -12 || top > height + 12 || bottom < -12) continue;
    const area = geometry.type === 'Polygon' || geometry.type === 'MultiPolygon';
    const d = segments.map(segment => drawLine(segment.map(project)) + (area ? 'Z' : '')).join(' ');
    const osm = p.osm_id ?? feature.id;
    drawn.push({ feature, d, area, point: [(left + right) / 2, (top + bottom) / 2], key: String(feature.id ?? p.layer + '-' + drawn.length), osm });
  }
  const roads = drawn.filter(e => e.feature.properties.layer === 'road');
  const wide = (f: MapFeature) => /^(primary|secondary|tertiary|residential|unclassified)/.test(f.properties.highway ?? '');
  const labels: XY[] = [];
  const renderedNames = new Set<string>();
  return <g strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    {(['green', 'water', 'building'] as const).map(layer => drawn.filter(e => e.feature.properties.layer === layer).map(e =>
      <path key={e.key} data-layer={layer} data-osm-id={e.osm} d={e.d} fillRule="evenodd"
        fill={e.area ? palette[layer] : 'none'} stroke={layer === 'building' ? '#DAD5C7' : palette[layer]}
        strokeWidth={e.area ? 0.65 : 3} />))}
    {roads.map(e => <path key={e.key} d={e.d} fill={e.area ? palette.road : 'none'} stroke="#DCD8C9" strokeWidth={wide(e.feature) ? 5.1 : 2.9} />)}
    {roads.map(e => <path key={e.key} data-layer="road" data-osm-id={e.osm} d={e.d} fill={e.area ? palette.road : 'none'}
      stroke={palette.road} strokeWidth={wide(e.feature) ? 3.7 : 1.8} />)}
    {drawn.filter(e => e.feature.properties.layer === 'place').map(e =>
      e.feature.geometry.type === 'Point' ? <circle key={e.key} data-layer="place" data-osm-id={e.osm} cx={e.point[0]} cy={e.point[1]} r="3.5" fill="#59765B" stroke="#F9F8EA" strokeWidth="1.5" /> :
        <path key={e.key} data-layer="place" data-osm-id={e.osm} d={e.d} fill="none" stroke="#A2AE95" strokeWidth="1" />)}
    {showNames && drawn.filter(e => e.feature.properties.name && e.feature.properties.layer !== 'building').sort((a, b) =>
      Number(a.feature.properties.layer === 'road') - Number(b.feature.properties.layer === 'road')).map(e => {
      const [x, y] = e.point;
      const name = e.feature.properties.name! + (e.feature.properties.highway === 'bus_stop' ? '公交站' : '');
      if (renderedNames.has(name) || labels.length >= 5 || x < 55 || x > width - 55 || y < 54 || y > height - 42 ||
          labels.some(([lx, ly]) => Math.abs(x - lx) < 100 && Math.abs(y - ly) < 35)) return null;
      labels.push(e.point); renderedNames.add(name);
      return <text key={e.key} data-layer="label" data-osm-id={e.osm} x={x} y={y} textAnchor="middle" fontSize="11"
        fontWeight="600" fill="#586855" stroke="#F3F6EC" strokeWidth="3.5" paintOrder="stroke">{name}</text>;
    })}
  </g>;
});

function Scene({ features, routeId, view, litIds, width, height, progress, trimMeters = 200, selectedArea, areaBounds, track, live }: Omit<Props, 'height'> & {
  features: MapFeature[]; width: number; height: number; selectedArea?: string; areaBounds?: [number, number, number, number];
}) {
  const uid = useId().replace(/:/g, '');
  const geometry = useMemo(() => {
    const paths = features.filter(isRoute);
    const area = selectedArea || routeId;
    const active = paths.find(f => f.properties.route_id === area);
    const overview = view === 'overview' && !selectedArea;
    const visibleRoutes = overview ? paths : active && !(view === 'today' && !routeId) ? [active] : [];
    const routes = visibleRoutes.map(f => ({
      feature: f, path: view === 'share' ? sharedOutline(f.geometry.coordinates, trimMeters) : f.geometry.coordinates,
    })).filter(r => r.path.length > 1);
    const context = view === 'share' ? [] : features.filter(f => !isRoute(f) &&
      (overview || (!!area && f.properties.area_ids?.includes(area))));
    const referenceBounds: LngLat[][] = areaBounds ? [[[areaBounds[0], areaBounds[1]], [areaBounds[2], areaBounds[3]]]] : [];
    const own = track && track.length > 1 && view !== 'share' ? [track] : [];
    const framing = routes.length ? [...routes.map(r => r.path), ...own] : own.length ? own : view === 'share' ? [] :
      referenceBounds.length && context.length ? referenceBounds : context.flatMap(f => parts(f.geometry));
    return { routes, context, project: framing.length ? projection(framing, width, height, view) : null, active };
  }, [features, routeId, view, width, height, trimMeters, selectedArea, areaBounds, track]);
  const { project, routes, context, active } = geometry;
  if (!project) return <p role="status" className="grid h-full place-content-center px-5 text-center text-[14px] font-bold">
    {view === 'share' && active ? '裁去两端各 200 米后，没有足够的路段可展示。' : '此路线暂无可展示的公开地理数据。'}</p>;
  const animated = active && progress !== undefined;
  const trail = animated ? pathUntil(active.geometry.coordinates, progress) : null;
  const position = animated ? project(pointAtFraction(active.geometry.coordinates, progress)) : null;
  const start = active && routeId && (view === 'today' || view === 'walk') ? project(active.geometry.coordinates[0]) : null;
  const bowlPt = active && routeId && (view === 'today' || view === 'walk') ? project(pointAtFraction(active.geometry.coordinates, 0.44)) : null;
  const showVeil = view === 'walk' || view === 'overview' || view === 'today';
  const corridors = showVeil ? [
    ...routes.filter(({ feature }) => litIds?.has(feature.properties.route_id!) || ((view === 'today' || view === 'overview') && feature.properties.route_id === routeId)).map(({ path }) => drawLine(path.map(project))),
    ...(trail && trail.length > 1 ? [drawLine(trail.map(project))] : []),
    ...(track && track.length > 1 ? [drawLine(track.map(project))] : []),
  ] : [];
  return <>
    <svg viewBox={`0 0 ${width} ${height}`} className="block h-full w-full"
      aria-label={view === 'share' ? '裁剪后的公开路网轮廓' : view === 'walk' ? '公开地图上的模拟散步进度' : '良渚公开地理数据地图'} role="img"
      data-map-source="openstreetmap" data-map-view={view}>
      <rect width={width} height={height} fill={view === 'share' ? '#EAF2E2' : '#EEF3E7'} />
      {view === 'share' && (
        <g aria-hidden="true" opacity="0.72">
          <circle cx={width * 0.16} cy={height * 0.24} r={width * 0.24} fill="#D5E8C8" />
          <circle cx={width * 0.84} cy={height * 0.78} r={width * 0.26} fill="#C7E4E8" />
          <path d={`M0 ${height * 0.74} Q ${width * 0.35} ${height * 0.58} ${width * 0.62} ${height * 0.76} T ${width} ${height * 0.62}`} fill="none" stroke="#FFFDF5" strokeWidth="6" strokeLinecap="round" opacity="0.65" />
          <path d={`M${width * 0.18} 0 Q ${width * 0.28} ${height * 0.45} ${width * 0.12} ${height}`} fill="none" stroke="#FFFDF5" strokeWidth="5" strokeLinecap="round" opacity="0.55" />
        </g>
      )}
      <Basemap features={context} project={project} width={width} height={height} showNames={view !== 'detail' && view !== 'share'} />
      {(showVeil || view === 'share') && (
        <ExplorationVeil
          width={width}
          height={height}
          corridors={view === 'share' ? routes.map(({ path }) => drawLine(path.map(project))) : corridors}
          opacity={view === 'share' ? 0.44 : view === 'overview' ? 0.36 : 0.58}
        />
      )}
      {routes.map(({ feature: f, path }) => {
        const id = f.properties.route_id!;
        const selected = view !== 'overview' || id === routeId || litIds?.has(id);
        const d = drawLine(path.map(project));
        const routeStroke = view === 'share'
          ? '#7B5CE0'
          : selected
            ? (litIds?.has(id) || view === 'today' ? '#7B5CE0' : palette.route)
            : '#9A9486';
        return <g key={id} fill="none" strokeLinecap="round" strokeLinejoin="round">
          {view === 'share' && <path d={d} stroke="#7B5CE0" strokeWidth="18" opacity="0.18" />}
          <path d={d} stroke="#FFFCF5" strokeWidth={view === 'overview' ? 7 : view === 'share' ? 11 : 9} />
          <path data-layer="route" data-route-id={id} data-osm-id={view === 'share' ? undefined : f.properties.osm_way_ids?.join(',') ?? f.properties.osm_id}
            d={d} stroke={routeStroke} strokeWidth={view === 'overview' ? 3.4 : view === 'share' ? 6 : 4.5}
            strokeDasharray={view === 'overview' && !litIds?.has(id) ? '6 5' : view === 'walk' ? '6 6' : undefined} />
        </g>;
      })}
      {view === 'share' && routes[0] && (() => {
        const pts = routes[0].path.map(project);
        const mid = pts[Math.floor(pts.length * 0.5)];
        const head = pts[0];
        const tail = pts[pts.length - 1];
        return (
          <g aria-hidden="true">
            {head && <FlagSticker x={head[0]} y={head[1]} />}
            {mid && <BowlSticker x={mid[0]} y={mid[1]} />}
            {tail && <ChestSticker x={tail[0]} y={tail[1]} />}
          </g>
        );
      })()}
      {track && track.length > 1 && view !== 'share' && <path data-layer="own-track" d={drawLine(track.map(project))} fill="none" stroke="#7B5CE0" strokeWidth="5.5" strokeDasharray="1 0" strokeLinecap="round" strokeLinejoin="round"><title>定位记录的实走轨迹（只存本机）</title></path>}
      {live && view !== 'share' && (() => { const [x, y] = project(live); return <circle data-layer="live" cx={x} cy={y} r="7" fill="#3A7BD5" stroke="#FFFFFF" strokeWidth="3"><title>当前定位</title></circle>; })()}
      {trail && trail.length > 1 && <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={drawLine(trail.map(project))} stroke="#FFFFFF" strokeWidth="10.5" />
        <path d={drawLine(trail.map(project))} stroke="#7B5CE0" strokeWidth="6" />
      </g>}
      {(view === 'today' || view === 'walk') && active && <>
        <g opacity={progress && progress > 0.55 ? 1 : 0.78}>
          <CupSticker x={width * 0.80} y={height * 0.34} />
          <Pill x={width * 0.80} y={height * 0.34 + 22} text={progress && progress > 0.55 ? '咖啡馆 · 已解锁' : '咖啡馆 · 待探索'} tone={progress && progress > 0.55 ? 'unlocked' : 'white'} maxWidth={width} />
        </g>
        <g opacity={progress && progress > 0.9 ? 1 : 0.78}>
          <ChestSticker x={width * 0.22} y={height * 0.62} />
          <Pill x={width * 0.22} y={height * 0.62 + 22} text={progress && progress > 0.9 ? '宝箱 · 已解锁' : '宝箱 · 待探索'} tone={progress && progress > 0.9 ? 'unlocked' : 'white'} maxWidth={width} />
        </g>
      </>}
      {bowlPt && <g>
        <BowlSticker x={bowlPt[0]} y={bowlPt[1]} />
        <Pill x={bowlPt[0]} y={bowlPt[1] + 22} text="水碗 · 已解锁" tone="unlocked" maxWidth={width} />
      </g>}
      {start && <g>
        <FlagSticker x={start[0]} y={start[1]} />
        <Pill x={start[0]} y={start[1] + 5} text="出发" tone="violet" maxWidth={width} />
      </g>}
      {position && <g transform={`translate(${position[0]} ${position[1]})`} data-layer="simulated-progress">
        <title>模拟进度</title>
        <circle r="27" fill="#7B5CE0" opacity="0.2" />
        <circle r="22" fill="#FFFFFF" stroke="#E8E2FB" strokeWidth="1.5" />
        <clipPath id={'cursor' + uid}><circle r="18.5" /></clipPath>
        <image href={mascot} x="-19" y="-19" width="38" height="38" preserveAspectRatio="xMidYMid slice" clipPath={'url(#cursor' + uid + ')'} />
      </g>}
    </svg>
    {!routes.length && view !== 'today' && <p className="absolute bottom-12 left-3 rounded-xl bg-cream px-3 py-2 text-[13px] font-bold shadow-sm">公开底图 · 暂无已核对的步行线</p>}
    {selectedArea && active?.properties.recommendation_eligible === false && <p className="absolute bottom-12 left-3 right-3 rounded-xl bg-cream px-3 py-2 text-[13px] font-bold shadow-sm">仅供查看 · {active.properties.access_note || '携犬准入待确认'}</p>}
  </>;
}

export function GeographicMap(props: Props) {
  if (props.view === 'report' || props.view === 'share') return <OpenStreetMap {...props} />;
  return <AmapWalkMap {...props} offlinePreview={<OpenStreetMap {...props} height={undefined} />} />;
}

function OpenStreetMap({ height, ...props }: Props) {
  const { map, error, retry } = useGeographicMap();
  const [selectedArea, setSelectedArea] = useState('');
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 350, height: height ?? 400 });
  const displayedArea = props.view === 'today' && !props.routeId && map ? Object.keys(map.areas)[0] : selectedArea;
  const inconsistent = useMemo(() => !!map && !!props.expectedVersion &&
    map.features.find(f => isRoute(f) && f.properties.route_id === props.routeId)?.properties.geometry_version !== props.expectedVersion,
    [map, props.routeId, props.expectedVersion]);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const update = () => {
      const w = node.clientWidth, h = node.clientHeight;
      if (w && h) setSize(before => before.width === w && before.height === h ? before : { width: w, height: h });
    };
    update();
    const watcher = new ResizeObserver(update);
    watcher.observe(node);
    return () => watcher.disconnect();
  }, []);
  return <div ref={frame} className="relative h-full w-full overflow-hidden bg-[#F1F4E9] text-ink" style={height ? { height } : undefined}>
    {inconsistent ? <div className="grid h-full place-content-center justify-items-center px-4 text-center" role="status">
      <p className="text-[14px] font-bold">路线数据已更新，请重新载入地图。</p>
      <button type="button" className="btn-ghost mt-2 min-h-11" onClick={() => window.location.reload()}>重新载入页面</button>
    </div> : map ? <>
      <Scene {...props} {...size} features={map.features} selectedArea={displayedArea} areaBounds={map.areas[displayedArea || props.routeId || '']?.bbox} />
      {props.view === 'today' && !props.routeId && <span className="absolute left-3 top-3 rounded-full bg-cream px-3 py-2 text-[13px] font-bold">{map.areas[displayedArea]?.name} · 区域预览</span>}
      {props.view === 'overview' && <select aria-label="查看地图区域" value={selectedArea} onChange={event => setSelectedArea(event.target.value)}
        className="absolute left-3 top-3 max-w-[69%] rounded-full border border-ink/15 bg-cream px-3 py-2 text-[13px] font-bold shadow-sm min-h-11">
        <option value="">良渚 · 全部区域</option>
        {Object.entries(map.areas).map(([id, area]) => <option key={id} value={id}>{area.name}</option>)}
      </select>}
      <a href={map.source.url} target="_blank" rel="noreferrer" data-map-attribution
        title={map.source.attribution + ' · ' + map.source.license + ' · 取数 ' + map.source.fetched_at.slice(0, 10)}
        className={`absolute right-2 z-10 inline-flex min-h-11 items-center text-[11px] font-bold underline underline-offset-2 ${props.view === 'today' ? 'top-2' : 'bottom-0'}`}>
        <span className="rounded-full bg-[#FFFCF4]/95 px-2 py-1 text-[#4B443A]">{map.source.attribution}</span>
      </a>
    </> : <div className="grid h-full place-content-center justify-items-center px-4 text-center" role="status">
      <p className="text-[14px] font-bold">{error ? '公开地图暂未取到。' : '正在读取良渚公开地图…'}</p>
      {error && <button type="button" className="btn-ghost mt-2 min-h-11" onClick={retry}>重新读取地图</button>}
    </div>}
  </div>;
}
