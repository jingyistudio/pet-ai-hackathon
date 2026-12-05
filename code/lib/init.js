import { ensureSchema } from './db.js';
import { seedDemoData } from './seed.js';

// 冷启动引导缓存的是「正在跑的那个 promise」，不是一个 ready 布尔。
// 为什么这么写（2026-08-07 体检 P0-3 顺带修）：
//   · 老写法 let ready=false 要等 await 全部结束才置位 —— 在这中间进来的并发请求
//     会各自再跑一遍 ensureSchema(200+ 条 DDL) + seedDemoData，
//     多写会撞 user_identities 的 UNIQUE(provider, provider_uid) → 那次请求 500。
//   · 而且任何一步抛错，ready 永远置不上位，之后每个请求都重跑一遍全套。
// 约束：
//   · ensureSchema 必须每次冷启动都跑 —— 建表 / ADD COLUMN IF NOT EXISTS 全靠它，
//     跳过会让新加的列在线上根本不存在。
//   · 失败要把缓存清掉让下次能重试，不能把一次数据库抖动变成永久熔断。
let bootstrap = null;

export async function ensureReady() {
  if (!bootstrap) {
    bootstrap = (async () => {
      await ensureSchema();
      await seedDemoData();
    })().catch((err) => {
      bootstrap = null; // 只有失败才清；成功后这个 promise 一直被复用
      throw err;
    });
  }
  return bootstrap;
}
