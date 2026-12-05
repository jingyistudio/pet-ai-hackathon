// POST /api/beta/redeem  { code }  →  { valid:boolean, message? }
// 内测码闸门（无 DB 也能校验）。白名单 = 默认 + 环境变量 BETA_CODES(逗号分隔)。
// 前端 beta.js 见非 {valid:true/false} 标准响应会回退本地白名单（DEMO2026/DEMOCODE/DEMOMIMI），故二者保持一致。
//
// 校验通过后【若有登录态】把码记到用户身上（users.beta_code），作为「按码分级重新生成次数」的档位依据
// （见 lib/quota.js / BETA_CODE_QUOTA_SPEC.md）。没登录态（开发预览）只校验、不写库，保持现有降级行为。
import { corsPreflight, json, error, readJson, clientIp } from '../../lib/http.js';
import { ensureSchema, sql } from '../../lib/db.js';
import { optionalAuth, getWxOpenid } from '../../lib/auth.js';
import {
  inviteQuotaForCode, isDevCode, devOpenidCheck, tierForCode, compareTiers, codeForUserRow, CODE_DEV_DENIED,
} from '../../lib/quota.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';

// 普通内测用户用 DEMO2026 / DEMOMIMI / DEMOCODE（default 档）。
//   DEMOREVIEW / DEMOTEST（review 档，给提审/核心体验）。
//   DEMOVIP（vip 档）。DEMOAMB（大使，带 20 人）。
//   各码对应的档位见 lib/quota.js 的 CODE_TIER。
// ⚠️ 无限档（dev）的码【不在这张表里】，它值钱：走 lib/quota.js 的 isDevCode（环境变量 DEV_BETA_CODES，
//    未配时暂时回落两个写死的老码并告警）。别把它们加回下面这个常量——那等于把钥匙又挂回门口。
const DEFAULT_CODES = ['DEMO2026', 'DEMOCODE', 'DEMOMIMI', 'DEMOREVIEW', 'DEMOTEST', 'DEMOVIP', 'DEMOAMB'];

function allowedCodes() {
  const env = (process.env.BETA_CODES || '')
    .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  return new Set([...DEFAULT_CODES, ...env]);
}

// 这个接口本来没有任何门：不用登录、不限次数，试对试错的返回还长得不一样 —— 等于一台「猜码机」，
//   猜中无限档的码就是没有上限的账单。这里按人（openid）+ 按 IP 双口径限住。
//   额度给得宽（正常人一辈子也就兑一两次，App 冷启动会静默补记一次），挡的是每秒几百次那种。
//   ⚠️ 限流表不可用时【不能顺带把兑换掐死】——本文件的承诺是「没有数据库也能校验」。
//      所以只有真的撞上限（429）才拦，其它异常记一笔就放行。
async function guardRedeemRate(req) {
  try {
    const openid = getWxOpenid(req);
    if (openid) await assertRateLimit({ scope: 'beta_redeem_user', subject: openid, limit: 20, windowSeconds: 3600 });
    await assertRateLimit({ scope: 'beta_redeem_ip', subject: clientIp(req), limit: 60, windowSeconds: 3600 });
    return true;
  } catch (e) {
    if (e && e.status === 429) return false;
    console.warn('[beta/redeem] 限流不可用，本次放行:', e && e.message);
    return true;
  }
}

// 兑同档 / 更低档的码时对用户说的话（2026-09-19 · create-12）。前端下一版见 kept:true 弹这句、不跳回生成页。
const KEPT_LOWER_MSG = '你现在的码额度更高，已经帮你留着啦';
const KEPT_SAME_MSG = '这个码和你现在的一样，次数没有变多';

// 这个人【现在】实际按哪一档算（和出图 / 会动版真闸门同一套判定，lib/quota.js）：
//   没兑过码 → free（free 档上线前注册的老伙伴按 default）；带着调试码、人名单配了却不在名单 → 按 default；
//   已作废 / 认不出的码 → default。查不到 → null（调用方照老规矩直接覆盖，不因一次查库失败卡住兑换）。
async function currentTier(userId, openid) {
  try {
    const { rows } = await sql`SELECT beta_code, created_at FROM users WHERE id = ${userId}::uuid LIMIT 1`;
    if (!rows.length) return null;
    let code = codeForUserRow(rows[0]);
    if (isDevCode(code)) {
      const chk = devOpenidCheck(openid);
      if (chk.configured && !chk.allowed) code = CODE_DEV_DENIED;
    }
    return { tier: tierForCode(code), recorded: !!rows[0].beta_code };
  } catch (e) {
    console.warn('[beta/redeem] 读现在的档位失败，照老规矩覆盖:', e && e.message);
    return null;
  }
}

// 把已校验通过的码记到当前登录用户身上（决定其重新生成额度档位）。没登录态 → 静默跳过。
//   返回 { kept, message }：新码不比现在的高（同档 / 更低）时没覆盖，kept=true 并带一句人话；其余 kept=false。
async function recordBetaCode(req, code) {
  try {
    const auth = await optionalAuth(req); // 云托管注入 openid → 取/建用户；开发预览无身份 → null
    if (!auth || !auth.userId) return { kept: false }; // 没登录态：只校验、不写库（保持降级行为）
    await ensureSchema(); // 幂等迁移 users.beta_code（首次部署后该列即存在）
    // 🔴 2026-09-19 create-12：兑码分高低，只升不降。原来「后兑换覆盖先前」：审核码（20 张）用完的人照超限提示
    //   输了个人人都知道的普通码，页面说通过、回去还是「次数用完」，上限还被永久降成 6 张、每只会动版少一次；
    //   输同档的别的码也静默「通过」、一次没多。现在：新码更高才覆盖；同档 / 更低一个字都不改、如实告诉他。
    //   ⚠️ 冷启动 app.js 会拿本地存的码再兑一次——本地存的可能正是那个更低的码，所以这里必须挡，不能指望前端。
    const cur = await currentTier(auth.userId, auth.openid || getWxOpenid(req));
    let result = { kept: false };
    const cmp = cur ? compareTiers(tierForCode(code), cur.tier) : 1;
    if (cmp < 0) {
      result = { kept: true, message: KEPT_LOWER_MSG };
    } else if (cmp === 0) {
      // 同档：额度不会变多。库里本来没记码（free 档上线前的老伙伴按 default 放行）的，顺手记上，免得以后掉档。
      if (!cur.recorded) await sql`UPDATE users SET beta_code = ${code} WHERE id = ${auth.userId}::uuid AND beta_code IS NULL`;
      result = { kept: true, message: KEPT_SAME_MSG };
    } else {
      await sql`UPDATE users SET beta_code = ${code} WHERE id = ${auth.userId}::uuid`; // 升档（或读不到现状时照老规矩）才覆盖
    }
    // 旋钮①发码即分档（EXEC_BRIEF_INVITE_ONLY_GATE §三）：兑码顺手按档设邀请额度（能带几个人进门）。
    //   GREATEST 只升不降：升级码=补足到更高档，不会因兑码把已发的名额缩水。
    //   已知副作用（可接受，勿加复杂逻辑）：重兑同档码会把用过的名额补满——额度非变现资源+重兑罕见。
    //   2026-09-19 create-12 复核：kept（生成额度不换）时也照跑——生成额度和邀请名额是两回事，
    //   审核码（20 张 / 带 5 人）的人兑大使码（10 张 / 带 20 人）：生成额度留着高的，带人名额照样补到 20，
    //   不然大使码对他就白兑了。和改之前每次兑码都跑这一句的口径一致。
    const inv = inviteQuotaForCode(code);
    await sql`UPDATE users SET invite_quota = GREATEST(COALESCE(invite_quota, 5), ${inv}) WHERE id = ${auth.userId}::uuid`;
    return result;
  } catch (e) {
    // 记码失败不影响兑换结果：用户仍放行，只是档位回落 default（绝不因此 500）。
    console.warn('[beta/redeem] 记录 beta_code 失败:', e && e.message);
    return { kept: false };
  }
}

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  try {
    const body = await readJson(req);
    const code = (body.code || '').toString().trim().toUpperCase();
    if (!code) return json(res, 200, { valid: false, message: '请输入内测码' });

    // 限流放在校验之前：要挡的正是「一秒试几百个码」，而不是某一个码。
    //   撞上限也回 200 —— 前端见到非 2xx 会回退本地白名单判定，那就等于绕开了这道门。
    if (!(await guardRedeemRate(req))) {
      return json(res, 200, { valid: false, message: '刚刚试的次数有点多，歇一会儿再来一次吧' });
    }

    // 无限档的码：光有码不够，人还得在名单上（码可能被人从公开仓库里捡走）。
    //   名单没配 = 不拦，只留日志（别在没人值守的时候掐断商家录入流程）。
    //   被挡下时【回和无效码一模一样的那句话】：多一句「这个码你用不了」就等于告诉对方「猜对了」。
    if (isDevCode(code)) {
      const chk = devOpenidCheck(getWxOpenid(req));
      if (!chk.configured) {
        console.warn('[beta/redeem] 有人兑了无限档调试码，但 DEV_QUOTA_OPENIDS 名单还没配 —— 本次放行，请尽快配上。');
      } else if (!chk.allowed) {
        console.warn('[beta/redeem] 拦下一次无限档调试码兑换：兑换人不在 DEV_QUOTA_OPENIDS 名单里。');
        return json(res, 200, { valid: false, message: '内测码无效，再确认一下～' });
      }
    }

    if (isDevCode(code) || allowedCodes().has(code)) {
      const rec = await recordBetaCode(req, code); // 通过 → 记档位（有登录态才写；同档 / 更低不覆盖）
      // kept：码是对的，但没换（现在的更高 / 一样）。valid 仍是 true——老前端只认 valid，别让它当成「码无效」。
      if (rec && rec.kept) return json(res, 200, { valid: true, kept: true, message: rec.message });
      return json(res, 200, { valid: true });
    }
    return json(res, 200, { valid: false, message: '内测码无效，再确认一下～' });
  } catch (e) {
    return error(res, e);
  }
}
