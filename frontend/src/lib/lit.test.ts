import { describe, expect, it } from 'vitest';
import { litState, walkGain } from './lit';
import type { RouteDetail } from './types';

const route = (id: string, distance_m: number, landmark: string): RouteDetail => ({
  id, name: id, walk_distance: 'short', distance_m, duration_min: 20, water: false, save_effort: false,
  path: [[120, 30], [120.01, 30.01]], path_source: 'sketch',
  waypoints: [{ name: '出发点（示意）', lng: 120, lat: 30 }, { name: landmark, lng: 120.005, lat: 30.005 }],
  notices: [], sources: [],
});
const ROUTES = [route('a', 1200, '白鹭公园'), route('b', 2800, '玉鸟集'), route('c', 6000, '绿道')];

describe('地图点亮', () => {
  it('示例历史（walk_001 这种编号）不点亮地图', () => {
    const s = litState([{ id: 'walk_001', route_id: 'a' }], ROUTES);

    expect(s.litIds.size).toBe(0);
    expect(s.exploredPct).toBe(0);
  });

  it('走过的路线按长度算探索比例，地标解锁，出发点不算地标', () => {
    const s = litState([{ id: 'walk_mabc12', route_id: 'a' }], ROUTES);

    expect(s.exploredPct).toBe(12);
    expect(s.unlocked).toEqual(['白鹭公园']);
  });

  it('旧示意记录与旧版地理记录不会点亮同编号的新步道', () => {
    const routes = [{ ...ROUTES[0], path_source: 'openstreetmap', geometry_version: 'revised-way' }];
    const old = [{ id: 'walk_old', route_id: 'a' }, { id: 'walk_v1', route_id: 'a', geometry_version: 'previous-way' }];
    expect(litState(old, routes).exploredPct).toBe(0);
    expect(litState([...old, { id: 'walk_v2', route_id: 'a', geometry_version: 'revised-way' }], routes).exploredPct).toBe(100);
  });

  it('只读区域不占可完成的里程，也不会因旧散步记录点亮', () => {
    const routes = [{ ...ROUTES[0], recommendation_eligible: true }, { ...ROUTES[1], recommendation_eligible: false }];
    const walks = [{ id: 'walk_a', route_id: 'a' }, { id: 'walk_b', route_id: 'b' }];
    const result = litState(walks, routes);
    expect(result.exploredPct).toBe(100);
    expect([...result.litIds]).toEqual(['a']);
  });

  it('第一次走某条路：新路、探索增加、解锁一处；同一条路再走不再增加', () => {
    const walks = [{ id: 'walk_x1', route_id: 'b' }, { id: 'walk_x2', route_id: 'b' }];

    expect(walkGain(walks.slice(0, 1), 'walk_x1', ROUTES)).toEqual({ isNewRoute: true, gainPct: 28, newlyUnlocked: ['玉鸟集'], exploredPct: 28 });
    expect(walkGain(walks, 'walk_x2', ROUTES).gainPct).toBe(0);
    expect(walkGain(walks, 'walk_x2', ROUTES).isNewRoute).toBe(false);
  });
});

describe('定位实走点亮', () => {
  const route = { ...ROUTES[0], path_source: 'openstreetmap', geometry_version: 'v1' };
  it('沿团队步道走够 60% 才点亮，走得少或没有覆盖率的不算', () => {
    const base = { route_id: 'a', geometry_version: 'v1', source: 'gps' };
    expect(litState([{ ...base, id: 'walk_g1', coverage: 0.4 }], [route]).exploredPct).toBe(0);
    expect(litState([{ ...base, id: 'walk_g2' }], [route]).exploredPct).toBe(0);
    expect(litState([{ ...base, id: 'walk_g3', coverage: 0.72 }], [route]).exploredPct).toBe(100);
  });
});
