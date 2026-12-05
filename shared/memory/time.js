/** 北京时间（UTC+8，无夏令时）的 ISO 8601 字符串，例：2026-12-06T18:50:00+08:00。docs/API.md 要求带时区。 */
const OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * @param {Date} date
 * @returns {string}
 */
export function toBeijingIso(date) {
  const shifted = new Date(date.getTime() + OFFSET_MS);
  return `${shifted.toISOString().slice(0, 19)}+08:00`;
}

/**
 * 取 ISO 字符串里写的小时（按字符串自己的时区，不转换），拿不到时返回 null。
 * @param {unknown} iso
 * @returns {number | null}
 */
export function hourOf(iso) {
  const m = typeof iso === 'string' ? /T(\d{2}):/.exec(iso) : null;
  if (!m) return null;
  const h = Number(m[1]);
  return h >= 0 && h <= 23 ? h : null;
}
