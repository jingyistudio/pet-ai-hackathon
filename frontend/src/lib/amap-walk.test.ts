import { describe, expect, it, vi } from 'vitest';
import { requestAmapWalk, type AmapWalkEndpoints, type AmapWalkingSdk } from './amap-walk';
import type { LngLat } from './types';

// Test coordinates only. These do not represent verified park entrances.
const endpoints: AmapWalkEndpoints = { origin: [120, 30], destination: [120.003, 30] };
const point = (lng: number) => ({ getLng: () => lng, getLat: () => 30 });
const steps = [{ path: [point(120), point(120.001)] }, { path: [point(120.001), point(120.003)] }];
type Search = InstanceType<AmapWalkingSdk['Walking']>['search'];

function fakeSdk(search: Search): AmapWalkingSdk {
  return {
    plugin: (_name, run) => run(),
    Walking: class { search = search; },
  };
}

describe('高德实时步行方案', () => {
  it('向 SDK 传独立的高德起终点并使用该次规划的距离、时间和去重坐标', async () => {
    const search = vi.fn<Search>((_from, _to, done) => {
      done('complete', { routes: [{ distance: 315, time: 245, steps }] });
    });
    const walk = await requestAmapWalk(fakeSdk(search), endpoints);
    expect(search).toHaveBeenCalledWith(endpoints.origin, endpoints.destination, expect.any(Function));
    expect(walk).toEqual({ path: [[120, 30], [120.001, 30], [120.003, 30]], distanceM: 315, durationS: 245 });
  });

  it.each([
    ['no_data', { routes: [] }],
    ['error', { info: 'INVALID_USER_KEY' }],
    ['complete', { routes: [{ distance: 100, time: 85, steps: [{ path: [point(120)] }] }] }],
    ['complete', { routes: [{ distance: 100, time: 85, steps: [steps[0], { path: [] }, steps[1]] }] }],
    ['complete', { routes: [{ distance: 100, time: 85, steps: [{ path: [point(120), point(182)] }] }] }],
  ])('查询失败或不完整时不显示任何连线 (%s)', async (status, result) => {
    const sdk = fakeSdk((_from, _to, done) => done(String(status), result));
    await expect(requestAmapWalk(sdk, endpoints)).rejects.toThrow('暂未取得');
  });

  it('无效或相同端点不调用高德', async () => {
    const search = vi.fn<Search>();
    for (const destination of [endpoints.origin, [NaN, 30] as LngLat]) {
      await expect(requestAmapWalk(fakeSdk(search), { ...endpoints, destination })).rejects.toThrow('起终点');
    }
    expect(search).not.toHaveBeenCalled();
  });

  it('离开页面后，即使 SDK 完成了异步加载也不发起规划', async () => {
    let ready = () => {};
    const search = vi.fn<Search>();
    const sdk = fakeSdk(search);
    sdk.plugin = (_name, run) => { ready = run; };
    const controller = new AbortController();
    const walk = requestAmapWalk(sdk, endpoints, controller.signal);
    controller.abort();
    ready();
    await expect(walk).rejects.toMatchObject({ name: 'AbortError' });
    expect(search).not.toHaveBeenCalled();
  });

  it('插件或网络没有回调时能结束加载', async () => {
    vi.useFakeTimers();
    try {
      const walk = requestAmapWalk(fakeSdk(() => {}), endpoints);
      const rejection = expect(walk).rejects.toThrow('超时');
      await vi.advanceTimersByTimeAsync(12_001);
      await rejection;
    } finally { vi.useRealTimers(); }
  });
});
