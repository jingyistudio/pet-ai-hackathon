// lib/tag-shop-stats.js — 门店牌带店名这条线的状态 → /healthz 的 tagShop 块（2026-11-17）
//   只读环境变量 + 内存，不 import 任何东西、不碰 DB（/healthz 绝不碰库）。
//   tableOk / any 由 lib/tag-shop.js 在真查过库之后写进来；本容器还没查过时两样都是 false。

// 总开关：环境变量 TAG_SHOP_FROM。不配＝开；配成 0 / false / off / no＝访客页不查牌。
export function tagShopFromOn() {
  const v = String(process.env.TAG_SHOP_FROM ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(v);
}

const state = { tableOk: false, any: false };
export function noteTagShopTable(ok) { state.tableOk = ok === true; }
export function noteTagShopAny(any) { state.any = any === true; }

// 只放三个真假值：on＝开关；tableOk＝本容器建表成功过；any＝本容器最近一次查到表里有没有任何一行。
export function tagShopStats() {
  return { on: tagShopFromOn(), tableOk: state.tableOk, any: state.any };
}
