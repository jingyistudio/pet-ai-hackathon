import path from 'node:path';
import { fileURLToPath } from 'node:url';
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/') + '/';
let pass=0, fail=0;
const ok=(n,c)=>{ if(c){pass++;console.log('  ✓',n);} else {fail++;console.log('  ✗',n);} };
const req = (headers={}) => ({ headers });

const G = await import(R+'source-gate.js');

console.log('档位解析：');
delete process.env.SOURCE_GATE;
ok('没配环境变量 → 默认 enforce（满档，不是裸奔）', G.gateMode()==='enforce');
process.env.SOURCE_GATE='乱填的东西';
ok('填错值 → 仍回落到 enforce，不会意外变成 off', G.gateMode()==='enforce');
for (const m of ['off','observe','strict-new','enforce']) {
  process.env.SOURCE_GATE=m;
  ok(`认得 ${m}`, G.gateMode()===m);
}

console.log('网关标记识别（2026-08-27 实测：只有 x-wx-source 公网伪造不进来）：');
ok('公网裸请求 → 无标记', G.gatewayMarkers(req({'x-wx-openid':'oABC'})).length===0);
ok('带 x-wx-source → 认', G.hasGatewayMarker(req({'x-wx-source':'wxapp'}))===true);
ok('空字符串的头不算', G.hasGatewayMarker(req({'x-wx-source':'   '}))===false);
ok('🔴 x-wx-appid 不作数（实测公网可伪造，第一版认它 = 一伪造就穿）',
   G.hasGatewayMarker(req({'x-wx-appid':'forged'}))===false);
ok('🔴 x-wx-cloudbase-access-token 也不作数（同样可伪造）',
   G.hasGatewayMarker(req({'x-wx-cloudbase-access-token':'forged'}))===false);
ok('其余七个可伪造的头，一个都不开门',
   ['x-wx-unionid','x-wx-env','x-wx-from-appid','x-wx-from-openid','x-wx-service','x-wx-cloudbase-accesstoken']
     .every((h)=>G.hasGatewayMarker(req({[h]:'forged'}))===false));

console.log('openid 形状兜底：');
ok('真实形状(28位以o开头) 放行', G.looksLikeOpenid('oABCdef1234567890_-XYZabcdef')===true);
ok('中文/空格 挡掉', G.looksLikeOpenid('随便编一个')===false);
ok('太短 挡掉', G.looksLikeOpenid('abc')===false);
ok('带斜杠等注入字符 挡掉', G.looksLikeOpenid('oABC/../../etc/passwd')===false);

console.log('统计只暴露安全信息（/healthz 是公开的）：');
G.observe(req({'x-wx-cloudbase-access-token':'超级机密的token值','x-wx-openid':'oRealUser1234567890abcdefgh'}));
G.observe(req({'x-wx-openid':'oRealUser1234567890abcdefgh'}));
const st = G.gateStats();
const dump = JSON.stringify(st);
ok('可伪造的头不计进「作数」那一栏', st.withMarkers===0 && st.withoutMarkers===2);
ok('但仍记进「只是看看」那一栏，方便观察真实流量', st.seenOther.includes('x-wx-cloudbase-access-token'));
ok('只回头的名字，不回头的值', !dump.includes('超级机密的token值'));
ok('统计里绝不出现 openid', !dump.includes('oRealUser1234567890abcdefgh'));
G.observe(req({'x-wx-source':'wxapp'}));
ok('真·作数的标记来了才计进 withMarkers', G.gateStats().withMarkers===1);

console.log('getWxOpenid（真文件）—— strict-new 档：');
const A = await import(R+'auth.js');
const REAL='oABCdef1234567890_-XYZabcdef';
process.env.SOURCE_GATE='strict-new';
ok('乱编的中文字符串 → 形状就不合法，直接不认', A.getWxOpenid(req({'x-wx-openid':'随便编一个'}))===null);
ok('真实形状 → 正常读出（这一档不拦身份，只在建号那步拦）', A.getWxOpenid(req({'x-wx-openid':REAL}))===REAL);

console.log('getWxOpenid —— 满档 enforce（这才是把公网彻底关在门外的那档）：');
process.env.SOURCE_GATE='enforce';
ok('🔴 公网伪造(无网关标记) → 当作没带身份', A.getWxOpenid(req({'x-wx-openid':REAL}))===null);
ok('真从小程序来(带 x-wx-source) → 照常读出，用户不受影响', A.getWxOpenid(req({'x-wx-openid':REAL,'x-wx-source':'wxapp'}))===REAL);
ok('支付/兑码/语音那批直接用 getWxOpenid 的调用方，一并被覆盖',
   A.getWxOpenid(req({'x-wx-openid':REAL}))===null && A.getWxOpenid(req({'x-wx-openid':REAL,'x-wx-source':'wxapp'}))===REAL);
ok('🔴 满档下拿可伪造的头也顶不开', A.getWxOpenid(req({'x-wx-openid':REAL,'x-wx-appid':'forged'}))===null);
process.env.SOURCE_GATE='off';
ok('排障档 off → 回到旧行为', A.getWxOpenid(req({'x-wx-openid':REAL}))===REAL);

console.log('管理员那条路（不碰数据库）：');
process.env.ADMIN_OPENIDS='oADMIN1234567890abcdefghijkl';
process.env.ADMIN_KEY='super-secret-admin-key';
const AD = await import(R+'admin-auth.js');
const adminHdr = {'x-wx-openid':'oADMIN1234567890abcdefghijkl'};
process.env.SOURCE_GATE='strict-new';
ok('🔴 公网伪造管理员 openid → 不再是管理员', AD.isAdminRequest(req(adminHdr))===false);
ok('真从小程序来的管理员 → 照常是管理员', AD.isAdminRequest(req({...adminHdr,'x-wx-source':'wxapp'}))===true);
ok('🔴 拿可伪造的头冒充管理员 → 挡住', AD.isAdminRequest(req({...adminHdr,'x-wx-appid':'forged'}))===false);
ok('管理口令这条路不受影响（备用钥匙还在）', AD.isAdminRequest(req({'x-admin-key':'super-secret-admin-key'}))===true);
ok('错的管理口令 → 拒', AD.isAdminRequest(req({'x-admin-key':'wrong'}))===false);
process.env.SOURCE_GATE='off';
ok('排障档 off → 回到旧行为（留个后路）', AD.isAdminRequest(req(adminHdr))===true);


// ── 2026-08-27 补：满档下「误伤探针」必须真的会涨 ───────────────────────────────
// 为什么补这条：第一版把 observe() 放在拦截之后，满档下 getWxOpenid 提前 return 了，
// 探针永远是 0 —— 挡下 4 个身份、面板显示 0，安全网等于坏的，还看不出来。
console.log('误伤探针（这条能抓住"统计放在拦截之后"这个错）：');
{
  process.env.SOURCE_GATE = 'enforce';
  const before = G.gateStats().openidNoSource;
  // 带身份、但没带那个作数的戳 —— 满档下正是会被新挡掉的那批
  A.getWxOpenid({ headers: { 'x-wx-openid': 'oMisfireProbe00000000000abc' } });
  const after = G.gateStats().openidNoSource;
  ok('🔴 满档拦下一个「带身份没带戳」的请求后，探针必须 +1', after === before + 1);

  // 正常小程序流量（带戳）不该让探针涨
  const b2 = G.gateStats().openidNoSource;
  A.getWxOpenid({ headers: { 'x-wx-openid': 'oNormalTraffic0000000000abc', 'x-wx-source': 'wxapp' } });
  ok('带戳的正常流量不会让探针涨（否则天天误报）', G.gateStats().openidNoSource === b2);
}

console.log(`\n${fail===0?'全绿':'有红'}：${pass} 过 / ${fail} 挂`);
process.exit(fail===0?0:1);
