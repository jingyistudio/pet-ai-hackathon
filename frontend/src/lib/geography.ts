import { useEffect, useState } from 'react';
import { distanceM, trimEnds } from '../../../shared/walk/playback.js';
import { client } from './services';
import type { LngLat } from './types';

export type Geometry =
  | { type: 'Point'; coordinates: LngLat }
  | { type: 'LineString'; coordinates: LngLat[] }
  | { type: 'Polygon'; coordinates: LngLat[][] }
  | { type: 'MultiLineString'; coordinates: LngLat[][] }
  | { type: 'MultiPolygon'; coordinates: LngLat[][][] };

export interface MapFeature {
  type: 'Feature';
  id?: string | number;
  geometry: Geometry;
  properties: {
    layer: 'building' | 'green' | 'water' | 'road' | 'place' | 'route';
    area_ids?: string[];
    route_id?: string;
    name?: string;
    osm_id?: string | number;
    osm_way_ids?: number[];
    highway?: string;
    geometry_version?: string;
    recommendation_eligible?: boolean;
    access_note?: string;
  };
}

export interface StreetMap {
  type: 'FeatureCollection';
  source: { attribution: string; url: string; fetched_at: string; license: string; license_url?: string };
  features: MapFeature[];
  areas: Record<string, { name: string; bbox: [number, number, number, number]; status: string; note?: string }>;
}

function coordinate(value: unknown): value is LngLat {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) &&
    Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
}

const line = (v: unknown): v is LngLat[] => Array.isArray(v) && v.length >= 2 && v.every(coordinate);
const rings = (v: unknown): v is LngLat[][] => Array.isArray(v) && v.length > 0 && v.every(line);

function isFeature(value: unknown): value is MapFeature {
  if (!value || typeof value !== 'object') return false;
  const f = value as Partial<MapFeature>;
  if (f.type !== 'Feature' || !f.properties || !f.geometry) return false;
  const { type, coordinates: coords } = f.geometry;
  if (f.properties.layer === 'route') return !!f.properties.route_id && type === 'LineString' && line(coords);
  switch (type) {
    case 'Point': return coordinate(coords);
    case 'LineString': return line(coords);
    case 'MultiLineString':
    case 'Polygon': return rings(coords);
    case 'MultiPolygon': return Array.isArray(coords) && coords.length > 0 && coords.every(rings);
    default: return false;
  }
}

function parseMap(value: unknown): StreetMap {
  const data = value as Partial<StreetMap> | null;
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) || !data.features.every(isFeature) ||
      !data.source?.attribution || !data.source.fetched_at || !/^https:\/\//.test(data.source.url)) {
    throw new Error('地图数据或来源不完整');
  }
  return { type: 'FeatureCollection', features: data.features, source: data.source, areas: data.areas ?? {} };
}

let loaded: Promise<StreetMap> | undefined;
export function useGeographicMap() {
  const [map, setMap] = useState<StreetMap>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    loaded ??= client.get('/api/map-data').then(parseMap).catch((problem) => {
      loaded = undefined;
      throw problem;
    });
    loaded.then(data => { if (alive) setMap(data); }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [attempt]);
  return { map, error, retry: () => { setError(false); setAttempt(n => n + 1); } };
}

/** Cut the shared outline using the measured public geometry, including when the route template changes. */
export function sharedOutline(path: LngLat[], meters: number) {
  const length = path.reduce((m, point, i) => i ? m + distanceM(path[i - 1], point) : 0, 0);
  return trimEnds(path, length, meters);
}
