/**
 * 网页版平台实现：只有这个文件可以直接碰 fetch 和 localStorage。
 * 比赛后迁小程序时，换成同接口的小程序实现，业务模块不改。
 */
import { definePlatform, unsupported } from './index.js';

/**
 * @param {Response} res
 */
async function readBody(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

/**
 * @param {{ fetchImpl?: typeof fetch, storageImpl?: Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'> }} [deps]
 * @returns {Readonly<import('./index.js').Platform>}
 */
export function createH5Platform({ fetchImpl = globalThis.fetch.bind(globalThis), storageImpl = globalThis.localStorage } = {}) {
  return definePlatform({
    async request({ method, url, headers, body }) {
      const res = await fetchImpl(url, { method, headers, body });
      return { status: res.status, data: await readBody(res) };
    },
    storage: {
      get(key) {
        const raw = storageImpl.getItem(key);
        if (raw === null) return null;
        try {
          return JSON.parse(raw);
        } catch {
          // 存的内容坏了（比如被手工改过）：按「没有这条」处理，但留个警告，不默默吞掉
          console.warn(`[platform/h5] 本地存储 ${key} 不是合法 JSON，已按空值处理`);
          return null;
        }
      },
      set(key, value) {
        storageImpl.setItem(key, JSON.stringify(value));
      },
      remove(key) {
        storageImpl.removeItem(key);
      },
    },
    recorder: { start: unsupported('recorder.start'), stop: unsupported('recorder.stop') },
    location: { getFuzzy: unsupported('location.getFuzzy') },
    share: { open: unsupported('share.open') },
  });
}
