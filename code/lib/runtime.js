// lib/runtime.js — 运行环境分流。
//   【中国】微信云托管 callContainer（小程序网络层只走它；零自有域名）
//   【海外】Vercel（H5）
// 仅作后端侧的市场→运行目标解析；小程序前端的 USE_CLOUD 开关在 miniprogram/utils/config.js（中国专用）。
import { activeMarket } from './market.js';

/** 'cloudrun'(微信云托管, 中国) | 'vercel'(海外) */
export function runtimeTarget() {
  return activeMarket() === 'overseas' ? 'vercel' : 'cloudrun';
}

export function isCloudRun() { return runtimeTarget() === 'cloudrun'; }
export function isVercel() { return runtimeTarget() === 'vercel'; }

export default { runtimeTarget, isCloudRun, isVercel };
