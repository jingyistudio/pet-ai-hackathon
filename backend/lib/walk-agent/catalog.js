import { readFileSync } from 'node:fs';
import { loadGeography, pathLengthMetres } from '../geography.js';

const TRAITS_FILE = new URL('../../../data/route-traits.json', import.meta.url);
const WALK_METRES_PER_MINUTE = 60;
let catalog;
let catalogMap;

/**
 * @typedef {{ lawn_gathering: boolean, crowded: boolean, narrow: boolean, quiet: boolean, label: string }} Traits
 * @typedef {{
 *   id: string, name: string, walk_distance: 'short' | 'mid' | 'long', distance_m: number, duration_min: number,
 *   water: boolean, save_effort: boolean, path: [number, number][], path_source: string, geometry_version: string,
 *   osm_way_ids: number[], walk_speed_m_per_min: number, field_verified: boolean, trait_basis: string,
 *   recommendation_eligible: boolean, access_note: string, direction: string,
 *   waypoints: { name: string, lng: number, lat: number }[], notices: string[],
 *   sources: import('../../../shared/format/sources.js').Source[], traits: Traits,
 * }} CatalogRoute
 */

/** @returns {CatalogRoute[]} */
export function loadCatalog() {
  const map = loadGeography();
  if (map === catalogMap) return catalog;
  const { source, features } = map;
  const traits = JSON.parse(readFileSync(TRAITS_FILE, 'utf8')).routes;
  catalog = features.filter(f => f.properties.layer === 'route').map(({ geometry, properties }) => {
    const id = properties.route_id;
    const path = geometry.coordinates;
    const distance_m = pathLengthMetres(path);
    const ways = properties.osm_way_ids;
    const access_note = properties.access_note || '路线按公开路网选取，通行和携犬准入以现场标志为准。';
    const notices = [
      access_note,
      '距离沿地图线测量，用时按每分钟 60 米估算。坡度、人流和狗的活动情况尚未经现场核验。',
    ];
    return {
      id, name: properties.name, path, path_source: 'openstreetmap', geometry_version: properties.geometry_version,
      osm_way_ids: ways, distance_m, duration_min: Math.max(1, Math.round(distance_m / WALK_METRES_PER_MINUTE)),
      walk_speed_m_per_min: WALK_METRES_PER_MINUTE, walk_distance: distance_m <= 1500 ? 'short' : distance_m <= 3000 ? 'mid' : 'long',
      water: properties.near_water === true, save_effort: false, field_verified: false,
      recommendation_eligible: properties.recommendation_eligible === true, access_note, direction: properties.direction,
      waypoints: [], notices,
      sources: [
        { type: 'web', name: '路线所用 OpenStreetMap 道路 ' + ways[0], provider: source.attribution,
          date: source.fetched_at.slice(0, 10), url: 'https://www.openstreetmap.org/way/' + ways[0] },
        { type: 'web', name: '地图快照及全部路段编号', provider: source.attribution, date: source.fetched_at.slice(0, 10), url: '/api/map-data' },
      ],
      trait_basis: 'team_area_estimate',
      traits: traits[id] || { lawn_gathering: false, crowded: false, narrow: false, quiet: false, label: '区域环境待核验' },
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
  catalogMap = map;
  return catalog;
}

/** 去掉内部用的 traits，给 GET /api/routes/:id。 @param {CatalogRoute} route */
export function publicRoute(route) {
  const { traits: _traits, ...rest } = route;
  return rest;
}
