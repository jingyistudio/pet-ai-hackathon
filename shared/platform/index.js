/**
 * 平台适配接口。业务模块只认这里的接口，不直接用 fetch、localStorage、wx.* 等平台对象。
 * 网页版实现在 ./h5.js；比赛后小程序版放进 pkg-walk（request 用 wx.cloud.callContainer，
 * storage 用 wx.setStorageSync，recorder 用 wx.getRecorderManager）。
 *
 * @typedef {import('../api/client.js').RequestFn} RequestFn
 *
 * @typedef {{
 *   get: (key: string) => unknown,
 *   set: (key: string, value: unknown) => void,
 *   remove: (key: string) => void,
 * }} Storage  值按 JSON 存取。
 *
 * @typedef {{
 *   start: () => Promise<void>,
 *   stop: () => Promise<{ format: 'wav' | 'mp3', base64: string }>,
 *   cancel?: () => void,
 * }} Recorder  工单 14 实现。
 *
 * @typedef {{
 *   request: RequestFn,
 *   storage: Storage,
 *   recorder: Recorder,
 *   location: { getFuzzy: () => Promise<{ latitude: number, longitude: number }> },
 *   share: { open: (payload: { title: string, url?: string }) => Promise<void> },
 * }} Platform
 */

/** 平台能力还没实现时抛出的错误，code 固定为 unsupported，调用方据此退回兜底（如文字输入）。 */
export class UnsupportedError extends Error {
  /** @param {string} name */
  constructor(name) {
    super(`平台能力「${name}」尚未实现`);
    this.name = 'UnsupportedError';
    this.code = 'unsupported';
  }
}

/**
 * 还没实现的能力统一用它占位，调用时报清楚的错，而不是静默失败。
 * @param {string} name
 * @returns {() => never}
 */
export function unsupported(name) {
  return () => {
    throw new UnsupportedError(name);
  };
}

/**
 * 校验并冻结一个平台实现：request 和 storage 必须有，其余可以先用 unsupported 占位。
 * @param {Platform} impl
 * @returns {Readonly<Platform>}
 */
export function definePlatform(impl) {
  if (typeof impl?.request !== 'function') throw new TypeError('平台实现缺少 request');
  const s = impl.storage;
  if (!s || typeof s.get !== 'function' || typeof s.set !== 'function' || typeof s.remove !== 'function') {
    throw new TypeError('平台实现缺少 storage.get / set / remove');
  }
  return Object.freeze({ ...impl });
}
