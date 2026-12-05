// ESM loader：把对 lib/db.js 的 import 替换成打到 pglite 的同形 shim。
// 只给 scripts/test-*.mjs 用；不进任何运行时代码路径。
let CFG = null;
export function initialize(data) { CFG = data; }
export async function load(url, context, next) {
  if (CFG && url === CFG.targetUrl) {
    return { format: 'module', shortCircuit: true, source: CFG.shim };
  }
  // 2026-09-13 加（向后兼容，老测试不传 extra 行为不变）：再顺手替换几个会出网 / 会跑种子数据的模块，
  //   比如 lib/wx-subscribe.js（测试里绝不能真给人发微信）、lib/init.js（别跑 seedDemoData 往测试库塞示例宠物）。
  //   extra = { <文件 URL>: <替身源码> }。
  if (CFG && CFG.extra && CFG.extra[url]) {
    return { format: 'module', shortCircuit: true, source: CFG.extra[url] };
  }
  return next(url, context);
}
