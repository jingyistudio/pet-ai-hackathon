// api/config/index.js — 客户端可读的运行时开关（无鉴权、可缓存）。
//   socialLaunched：社交（真实照片 UGC）是否已对正式版开放。默认 false；备案+社交类目通过后
//     在云托管配 env SOCIAL_LAUNCHED=true 即翻开（不改代码），配合再提审一次正式版。
//   双版本自动分流见 EXEC_BRIEF_A_SOCIAL §5：develop/trial 全功能，release 且 !socialLaunched 显示「即将开放」占位。
//   inviteOnly：全封闭邀请制大门（EXEC_BRIEF_INVITE_ONLY_GATE_2026-07-08）。默认 false=门不露面；
import { corsPreflight, json, error } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return json(res, 200, {
      socialLaunched: String(process.env.SOCIAL_LAUNCHED || '').toLowerCase() === 'true',
      inviteOnly: String(process.env.INVITE_ONLY || '').toLowerCase() === 'true',
    }, req);
  } catch (e) {
    return error(res, e);
  }
}
