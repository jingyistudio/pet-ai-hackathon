//
//   · 能做的本领只看 lib/pet-unlock.js ANIM_SKILLS_BY_SPECIES（狗 握手/击掌/转圈/趴下，猫 握手/击掌/转圈）；非猫狗只给呼吸。
//   · 额度＝pets.skill_gen_count，绑了牌的每只免费 FREE_SKILL_CLIPS（3）段，【和码档位脱钩】；管理员 / dev 不限。
//   · 必须先有呼吸（本领片的输入就是呼吸那段的首帧）；绑牌这道闸和呼吸同一个 canGenerateVideo。
//   · 主人点一下「把这 3 个本领做成动作」才出，不自动出；默认取他在「会的本领」里挑的、能做的，不够从能做的里补。
//   · 同时只有一单（pending_skill_job，和呼吸的 pending_video_job 分开记，互不卡）；失败只退一次。
// 记账照 lib/petvideo-jobs.js 的路数（本仓没有事务）：预扣 + 占位一条 UPDATE；退 / 结账都带「pending 还是这一单」的守卫，谁先到谁结，只结一次。
//   一单可以有好几段：预扣 n 段，结账时按「没做好的那几段」退（failed 段数，封顶预扣数）。
import { randomUUID } from 'node:crypto';
import { sql } from './db.js';
import { ANIM_SKILLS_BY_SPECIES } from './pet-unlock.js';
import { noteSkill } from './skill-stats.js';
import { noteArrears } from './ark-arrears.js';
import { skillClipsForRow, clipUrlPair } from './pet-clips.js';
import { LEGACY_GIFT_SKILL_CLIPS, skillSpinOpenFor, SPIN_SKILL } from './skill-gate.js';

// 管理员（不限）显示用的段数。普通主人送几段按这只领的那一刻记的 pets.skill_free_n（2026-10-19 起新领 2、之前领的 3，
//   lib/skill-gate.js freeSkillClipsOf）——额度判断别再直接用这个常数。
export const FREE_SKILL_CLIPS = 3;
export const SKILL_KEY = { 握手: 'shake', 击掌: 'highfive', 转圈: 'spin', 趴下: 'liedown' };
export const KEY_LABEL = Object.fromEntries(Object.entries(SKILL_KEY).map(([l, k]) => [k, l]));
export const RESERVE_PREFIX = '~s:';
export const RESERVE_STALE_MS = 2 * 60 * 1000;
//   加工厂那头每单自己也有 60 分钟整单上限（tools/pet-video-pipeline/skill-job.mjs），到点先标 failed、这边一问就退；
//   这里的 3 小时是「加工厂被缩容 / 重启把单丢了、又一直联系不上」时的兜底，别调小——调小会把还在正常出片的单提前退掉。
export const JOB_MAX_MS = 3 * 60 * 60 * 1000;

// ── 换了样子，本领动作片一起作废（2026-10-13 · 排 bug 1-3）──────────────────────────────
// 以前三处换形象（api/media/upload.js 用自己的图、api/pets/[petId].js 改资料换图、api/pets/index.js 重新生成）只清呼吸，
//   本领动作片（skill_clips）和在做的那单（pending_skill_job）都留着 → 点本领放的是旧样子，切都切不回来。
// 怎么算（写进每条换形象的 UPDATE 里，和换图同一刻生效）：
//   · skill_clips 写成 SKILL_LOOK_RESET（v2、一段都没有）——不写 NULL：NULL 会回落到预置切片（72 号 / 豆丁丁、复制形象的源那只），那是旧样子；
//   · 在做的那单作废：pending_skill_* 清空，它做好了回来对不上号，lib/skill-anim.js settleSkillJob 不落库；
//   · 额度：这只历史上出现过的不同形象图 < SKILL_RESET_MAX_LOOKS 张 → 用掉的段数清零（换了样子要重做，免费 3 段重新给）；
//     到了上限 → 不清零，只把作废那单扣的段数退回来（和呼吸 VIDEO_RESET_MAX_IMAGES 同一个天花板，防换图白拿额度）。
export const SKILL_LOOK_RESET = JSON.stringify({ v: 2, clips: {}, reset: 'look' });
export const SKILL_RESET_MAX_LOOKS = 12;
export async function skillResetAllowed(petId) {
  try {
    const { rows } = await sql`
      SELECT COUNT(DISTINCT blob_url)::int AS n FROM media_assets
      WHERE pet_id = ${petId} AND asset_type IN ('generated_image', 'original_photo', 'avatar')`;
    return Number((rows[0] && rows[0].n) || 0) < SKILL_RESET_MAX_LOOKS;
  } catch (e) {
    return true; // 查不到形象履历时放行（同呼吸那条：宁可少拦一次，不让正常换图的人做不了动作）
  }
}

export function kindOf(species) {
  const s = String(species || '').trim();
  return s === 'dog' ? '小狗' : (s === 'cat' ? '小猫' : '');
}
// 现在还能做哪几样（做成动作的可选列表 / 派单都只认它）。admin：管理员不受「转圈先不给」限制（lib/skill-gate.js skillSpinOpenFor）。
export function animatableSkills(species, { admin = false } = {}) {
  const spin = skillSpinOpenFor({ admin });
  return (ANIM_SKILLS_BY_SPECIES[String(species || '').trim()] || []).filter((l) => SKILL_KEY[l] && (spin || l !== SPIN_SKILL));
}

// 这次要做哪几段：先拿主人挑的（按他挑的顺序）里能做、还没有的，不够从能做的里按清单顺序补；最多 want 段。
//   requested（前端点名要的）给了就只认它里面能做、还没有的。
export function pickSkills({ species, chosen, have, want, requested, admin = false }) {
  const can = animatableSkills(species, { admin });
  const has = new Set(have || []);
  const ok = (l) => can.includes(l) && !has.has(l);
  if (Array.isArray(requested) && requested.length) {
    return [...new Set(requested.map(String))].filter(ok).slice(0, Math.max(0, want));
  }
  const out = [];
  for (const l of (Array.isArray(chosen) ? chosen : [])) if (ok(l) && !out.includes(l)) out.push(l);
  for (const l of can) if (ok(l) && !out.includes(l)) out.push(l);
  return out.slice(0, Math.max(0, want));
}

// skill_clips 新格式（用户自己出的片在 COS，全地址）：{ v:2, clips: { 本领名: { webp, gif } } }。
//   老格式 { dir, skills:{本领名:文件名} }（72 号 / 豆丁丁，文件随容器烘在 /media 下）由 lib/pet-clips.js 读；
//   合并时把老格式按它原来的地址转成全地址一起存（toUrl 由调用方给，和 pet-clips 的 pair 同一套）。
export function mergeClips(stored, add, toUrl) {
  let s = stored;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = null; } }
  const clips = {};
  if (s && s.v === 2 && s.clips && typeof s.clips === 'object') Object.assign(clips, s.clips);
  else if (s && s.dir && s.skills && typeof toUrl === 'function') {
    for (const [label, name] of Object.entries(s.skills)) if (typeof name === 'string' && name) clips[label] = toUrl(String(s.dir), name);
  }
  // ms（2026-10-19 晚）：这一段多长，前端按它切回呼吸；没有就不带（老片子前端按 10 秒）
  for (const [label, c] of Object.entries(add || {})) if (c && c.webp && c.gif) clips[label] = { webp: String(c.webp), gif: String(c.gif), ...(Number.isFinite(Number(c.ms)) && Number(c.ms) >= 1000 && Number(c.ms) <= 30000 ? { ms: Math.round(Number(c.ms)) } : {}) };
  return { v: 2, clips };
}

// ── 记账 ────────────────────────────────────────────────────────────────
export async function readSkillRow(petId) {
  const { rows } = await sql`
    SELECT id, owner_id, species, profile, idle_webp, idle_poster, skill_clips, provision,
           COALESCE(skill_gen_count,0) AS used, pending_skill_job, pending_skill_at, COALESCE(pending_skill_n,0) AS pending_n, pending_skill_list,
           skill_free_n
    FROM pets WHERE id = ${petId} LIMIT 1`;
  return rows[0] || null;
}

// 预扣 n 段 + 占位（一条 UPDATE；已经有单在飞 / 剩的不够 → 不成）。charge=false（管理员）只占位不扣。
export async function reserveSkill(petId, { n, charge, list }) {
  const token = RESERVE_PREFIX + randomUUID().replace(/-/g, '').slice(0, 20);
  const inc = charge ? n : 0;
  const { rows } = await sql`UPDATE pets
      SET skill_gen_count = COALESCE(skill_gen_count,0) + ${inc},
          pending_skill_job = ${token}, pending_skill_at = now(), pending_skill_n = ${inc},
          pending_skill_list = ${JSON.stringify(list || [])}::jsonb
    WHERE id = ${petId} AND pending_skill_job IS NULL
      AND (${!charge}::boolean OR COALESCE(skill_gen_count,0) + ${inc} <= COALESCE(skill_free_n, ${LEGACY_GIFT_SKILL_CLIPS}))
    RETURNING skill_gen_count`;
  if (!rows.length) return { ok: false };
  return { ok: true, token, used: Number(rows[0].skill_gen_count) || 0 };
}

export async function commitSkill(petId, token, jobId) {
  const { rows } = await sql`UPDATE pets SET pending_skill_job = ${jobId}, pending_skill_at = now()
    WHERE id = ${petId} AND pending_skill_job = ${token} RETURNING id`;
  return rows.length > 0;
}

// 派不出去 / 占位过期 / 加工厂说失败或把单丢了：整单退（预扣多少退多少）+ 清占位。只动 pending 还是这一单的那一行。
export async function refundSkill(petId, jobOrToken) {
  const { rows } = await sql`UPDATE pets
      SET skill_gen_count = GREATEST(COALESCE(skill_gen_count,0) - COALESCE(pending_skill_n,0), 0),
          pending_skill_job = NULL, pending_skill_at = NULL, pending_skill_n = 0, pending_skill_list = NULL
    WHERE id = ${petId} AND pending_skill_job = ${jobOrToken}
    RETURNING skill_gen_count`;
  return rows.length ? { refunded: true, used: Number(rows[0].skill_gen_count) || 0 } : { refunded: false };
}

// 做完了：合格的几段并进 skill_clips，没做好的几段退额度（封顶预扣数），清占位。守卫＝pending 还是这一单 → 只结一次。
//   clips / failed 用本领名（中文）；toUrl 见 mergeClips。返回 { settled, petId, added:[本领名], failed:[本领名] }。
export async function settleSkill(petId, jobId, { clips, failed }, toUrl) {
  const row = await readSkillRow(petId);
  if (!row || row.pending_skill_job !== jobId) return { settled: false };
  const back = Math.min((failed || []).length, Number(row.pending_n) || 0);
  //   mergeClips 不管有没有新片总是返回 { v:2, clips }——一只 skill_clips 本来是 NULL 的复制宠物（722：靠 provision.lookFrom 回落到源宠物的预置动作），
  //   撞上一次空成功就被写成 { v:2, clips:{} }；skillClipsForRow 一看到 v2 就只认库里这份、不再回落，借来的动作全丢了（10-16「学好了却没动作」的根因）。
  //   没有新片就什么都别合并：只清 pending、退次数，skill_clips 原样（NULL 仍是 NULL，回落照常；老格式 / v2 也原样）。有新片照旧合并。
  const hasNew = Object.values(clips || {}).some((c) => c && c.webp && c.gif);
  //   自己做成 1 段之后，借来的 3 段就被 { v:2, 那 1 段 } 顶掉了（v2 只认库里）；复制就是同一个样子，借来的片本来就是对的。
  //   skillClipsForRow(row, lookFrom) 算出来的就是读出来给主人看的那套（库里的 / 老格式 / 回落预置）；换过样子、故意写成空 v2 的算出来本来就是空，不会把旧样子的预置带回来。
  const base = hasNew ? (skillClipsForRow(row, lookFromOfRow(row)) || null) : null;
  const { rows } = hasNew
    ? await sql`UPDATE pets
      SET skill_clips = ${JSON.stringify(mergeClips(base ? { v: 2, clips: base } : row.skill_clips, clips, toUrl))}::jsonb,
          skill_gen_count = GREATEST(COALESCE(skill_gen_count,0) - ${back}, 0),
          pending_skill_job = NULL, pending_skill_at = NULL, pending_skill_n = 0, pending_skill_list = NULL,
          updated_at = now()
    WHERE id = ${petId} AND pending_skill_job = ${jobId}
    RETURNING skill_gen_count`
    : await sql`UPDATE pets
      SET skill_gen_count = GREATEST(COALESCE(skill_gen_count,0) - ${back}, 0),
          pending_skill_job = NULL, pending_skill_at = NULL, pending_skill_n = 0, pending_skill_list = NULL,
          updated_at = now()
    WHERE id = ${petId} AND pending_skill_job = ${jobId}
    RETURNING skill_gen_count`;
  if (!rows.length) return { settled: false };
  return { settled: true, petId, added: Object.keys(clips || {}), failed: failed || [], refunded: back, used: Number(rows[0].skill_gen_count) || 0 };
}

// 加工厂里这一单现在怎样（照 petvideo-jobs workerJobStatus）：running / succeeded / failed / lost / unreachable。
export async function workerSkillStatus(jobId, timeoutMs) {
  const base = String(process.env.PETVIDEO_WORKER_URL || '').trim().replace(/\/$/, '');
  if (!base || !jobId) return { state: 'unreachable' };
  try {
    const wr = await fetch(`${base}/skill?jobId=${encodeURIComponent(jobId)}`, { signal: AbortSignal.timeout(Math.max(300, timeoutMs || 6000)) });
    const wj = await wr.json().catch(() => null);
    if (!wj || typeof wj !== 'object') return { state: 'unreachable' };
    if (wr.status === 404) return { state: 'lost', error: String(wj.error || '') };
    if (!wr.ok) return { state: 'unreachable' };
    return stateFromWorkerView(wj);
  } catch (e) {
    return { state: 'unreachable' };
  }
}

// 加工厂那边一单的样子（/skill 回包或桶里的状态文件）→ 后台认的结局；本领键名（shake…）换回中文。
function stateFromWorkerView(wj) {
  if (wj.status === 'succeeded') {
    const clips = {}; const failed = [];
    for (const [k, c] of Object.entries(wj.clips || {})) if (KEY_LABEL[k] && c && c.webp && c.gif) clips[KEY_LABEL[k]] = { webp: String(c.webp), gif: String(c.gif), ...(Number.isFinite(Number(c.ms)) && Number(c.ms) >= 1000 && Number(c.ms) <= 30000 ? { ms: Math.round(Number(c.ms)) } : {}) };
    for (const k of (wj.failed || [])) if (KEY_LABEL[k]) failed.push(KEY_LABEL[k]);
    return { state: 'succeeded', clips, failed, checks: wj.checks || {}, tokens: Number(wj.tokens) || 0, alert: /^[a-z_]{1,40}$/.test(String(wj.alert || '')) ? String(wj.alert) : '' };
  }
  if (wj.status === 'failed') return { state: 'failed', error: String(wj.error || '') };
  return { state: 'running' };
}

// ── 不叫醒加工厂也能知道一单的结局：直接读桶里的状态文件（2026-10-19）────────────────────────────
// 加工厂每单都把状态写一份公开小 JSON：pets/skill/_jobs/<单号>.json（tools/pet-video-pipeline/job-state.mjs；v128 起）。
//   结局（succeeded / failed）那份带成品地址和每段的检查数；还在跑的那份每 20 秒刷新 updatedAt（心跳），超过 5 分钟没刷新＝那台没了。
//   读它不用叫醒加工厂（睡着的加工厂第一下要 1 分多钟），3 小时自愈和定时结账都先读它。
//   返回：succeeded / failed（含 worker_died）/ running / missing（桶里没有：v128 之前的单，或写失败）/ unknown（读失败：网络、超时）。
export const SKILL_STATE_PREFIX = 'pets/skill/_jobs/';
export const SAFE_SKILL_JOB = /^skill-[a-z0-9]{4,16}-\d{1,6}$/; // 同 tools/pet-video-pipeline/job-state.mjs SAFE_JOB_ID
const SKILL_STATE_STALE_MS = 5 * 60 * 1000;
export async function readSkillJobFile(jobId, { timeoutMs = 2500, fetchFn = fetch, urlOf = null, now = Date.now() } = {}) {
  const id = String(jobId || '');
  if (!SAFE_SKILL_JOB.test(id)) return { state: 'missing' };
  try {
    let url = urlOf ? urlOf(SKILL_STATE_PREFIX + id + '.json') : '';
    if (!url) {
      const storage = (await import('./storage/provider.js')).default;
      url = storage.publicUrl(SKILL_STATE_PREFIX + id + '.json');
    }
    if (!/^https?:\/\//.test(String(url || ''))) return { state: 'unknown' };
    const r = await fetchFn(`${url}?t=${now}`, { signal: AbortSignal.timeout(Math.max(300, timeoutMs)) });
    if (r.status === 403 || r.status === 404) return { state: 'missing' };
    if (r.status !== 200) return { state: 'unknown' };
    const rec = await r.json();
    if (!rec || typeof rec !== 'object') return { state: 'unknown' };
    if (rec.status === 'succeeded' || rec.status === 'failed') return stateFromWorkerView(rec);
    const t = Date.parse(rec.updatedAt || '');
    if (!Number.isFinite(t) || now - t >= SKILL_STATE_STALE_MS) return { state: 'failed', error: 'worker_died' };
    return { state: 'running' };
  } catch (e) {
    return { state: 'unknown' };
  }
}

// 一单现在到底怎样：先读桶里的状态文件（不叫醒加工厂）；桶里没有 / 读不到再问加工厂。
//   返回 workerSkillStatus 那几种：succeeded / failed / lost / running / unreachable。
export async function skillJobOutcome(jobId, { readFile = readSkillJobFile, askWorker = workerSkillStatus, workerTimeoutMs = 2500 } = {}) {
  const f = await readFile(jobId);
  if (f.state === 'succeeded' || f.state === 'failed' || f.state === 'running') return f;
  return askWorker(jobId, workerTimeoutMs);
}

// 头 20 只进管理员抽查列表：每段做好的片记一条事件（payload 带地址和检查数），/api/admin/skill-clips 读。
export async function logSkillClips(petId, ownerId, clips, checks) {
  for (const [label, c] of Object.entries(clips || {})) {
    try {
      const ck = (checks || {})[SKILL_KEY[label]] || null;
      await sql`INSERT INTO events (event_name, pet_id, user_id, source, payload)
        VALUES ('skill_clip_made', ${petId}, ${ownerId}::uuid, 'skill_anim', ${JSON.stringify({ skill: label, webp: c.webp, gif: c.gif, checks: ck, by: ownerId ? 'owner' : 'admin_provision' })}::jsonb)`;
    } catch (e) { /* 抽查列表少一条不影响主人拿到片 */ }
  }
}

// 没做成的每一段也记一条（2026-10-19）：以前只记做成的（logSkillClips），没过的那几段为什么没过（checks[k].why：
//   no_output 流水线没跑通 / edge 贴边 / blink 眨眼 / seam_* 接缝 / not_same / deformed / gen_failed）哪儿都查不到，
//   四单 24 段全是 no_output 也没人知道。payload 只有本领、原因、第几次、单号，和 skill_clip_made 一样不放地址以外的东西。
export async function logSkillFails(petId, ownerId, jobId, failed, checks) {
  for (const label of (failed || [])) {
    const ck = (checks || {})[SKILL_KEY[label]] || null;
    try {
      await sql`INSERT INTO events (event_name, pet_id, user_id, source, payload)
        VALUES ('skill_clip_failed', ${petId}, ${ownerId ? String(ownerId) : null}::uuid, 'skill_anim', ${JSON.stringify({ skill: label, why: (ck && ck.why) || '', attempts: (ck && ck.attempts) || 0, job: String(jobId || ''),
          // 贴边那种（10-19 加）：哪一边几帧 + 碰边那一帧的缩略图地址（加工厂传进桶 pets/skill/_rejects/），管理员抽查表直接看
          edge: (ck && ck.srcEdge) || null, cut: (ck && ck.cutSide) || null, shot: (ck && /^https?:\/\//.test(String(ck.edgeShot || '')) ? String(ck.edgeShot) : '') })}::jsonb)`;
    } catch (e) { /* 少记一条不影响结账 */ }
  }
}

// 一单的结局就地结账（轮询 / 再点 / 重开 App 谁先看到谁结）。st 来自 workerSkillStatus。
export async function settleFromStatus(petId, jobId, st, toUrl) {
  if (st.state === 'failed' || st.state === 'lost') {
    noteSkill('settled', st.state === 'lost' ? 'lost' : 'failed');
    // 整单没做成：先记下这一单本来在学哪几样（退款会把 pending_skill_list 清掉），退了才说。
    const before = await readSkillRow(petId);
    const list = (before && before.pending_skill_job === jobId && Array.isArray(before.pending_skill_list)) ? before.pending_skill_list : [];
    const r = await refundSkill(petId, jobId);
    if (r.refunded && before) await noteSkillDone(before.owner_id, petId, jobId, [], list);
    return { ...r, outcome: 'failed' };
  }
  if (st.state === 'succeeded') {
    const r = await settleSkill(petId, jobId, st, toUrl);
    if (r.settled) {
      // 一段都没进宠物身上＝不算成功，单独记 empty（2026-10-19：healthz 记了 3 次 succeeded，其实四单 0 段——加工厂「跑完了、全不合格」也回 succeeded）
      noteSkill('settled', (r.added || []).length ? 'succeeded' : 'empty');
      if (st.alert) {
        noteSkill('alert', st.alert); // 火山欠费之类：/healthz skill.alert 亮出来（2026-10-19）
        if (st.alert === 'account_overdue') noteArrears('skill'); // 同时点亮总的欠费灯 /healthz arrears
      }
      const row = await readSkillRow(petId);
      await logSkillClips(petId, row && row.owner_id, st.clips, st.checks);
      await logSkillFails(petId, row && row.owner_id, jobId, r.failed, st.checks);
      if (row) await noteSkillDone(row.owner_id, petId, jobId, r.added || [], r.failed || []);
    }
    return { ...r, outcome: 'succeeded' };
  }
  return { outcome: st.state };
}

//   学会了哪几样 + 哪样这次没做好（次数已经退回，可以再试）；一单只说一次（dedupe_key 带 jobId，结账本身也只结一次）。
//   问候没记上不影响片子本身：吞掉错误。
export async function noteSkillDone(ownerId, petId, jobId, ok, fail) {
  if (!ownerId || !petId || !jobId) return;
  const okL = (ok || []).filter((l) => SKILL_KEY[l]);
  const failL = (fail || []).filter((l) => SKILL_KEY[l] && !okL.includes(l));
  if (!okL.length && !failL.length) return;
  try {
    const { notify } = await import('./social-notify.js');
    await notify({
      targetOwnerId: String(ownerId), targetPetId: petId, type: 'skill_done',
      subjectId: `ok:${okL.join(',')}|fail:${failL.join(',')}`, dedupeKey: `skill_done|${petId}|${jobId}`,
    });
  } catch (e) { /* noop */ }
}

// 这只的形象复制自哪只（管理员「复制形象」工具写在 provision.lookFrom；同 lib/pets.js lookFromOf）
function lookFromOfRow(row) {
  let p = row && row.provision;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = null; } }
  return (p && typeof p === 'object' && !Array.isArray(p) && p.lookFrom) ? p.lookFrom : null;
}

// 图图 / 722 的「做成动作」卡在「学着呢」一天多。根因：技能线只抄了视频线（lib/petvideo-reconcile.js）自愈的一半——
//   · 占位（~s: 开头：点「开始做」那一刻先占的位，派给加工厂成功才换成真单号）半路死掉后，唯一的清理路径是主人【再点一次】
//     （api/genai/skill.js）；可有单在飞时前端把那一颗藏起来（pages/pet skillMakeOn 要 !sg.pending），右排换成「学着呢」，
//     /api/me 对占位又不给任务号（task:''）、前端 _pollSkill 没任务号就不轮询——没人清、不轮询、没按钮，三头全堵死；
//   · 真单号也一样：/api/me 只做一次 1.5 秒的结账，加工厂睡着（冷启动先回 503）就判「联系不上」放过；
//     单丢了（加工厂重启 / 缩容，任务表只在内存里）回 404 才会被退——前提是有人在它醒着的时候问；也没有「最多挂多久」。
// 现在 /api/me 每次先清一遍（同一次响应里就干净）：占位超 2 分钟 / 真单超 JOB_MAX_MS → 整单退（refundSkill：预扣多少退多少）+ 清标记。
// 返回 { why, list } 表示清掉了，null＝没动。幂等：refundSkill 带「pending 还是这一单」的守卫，同一单只退一次。
// 问不到结局（加工厂睡着、桶读不到）时最多等多久才当丢了（2026-10-19）。
export const JOB_GIVEUP_MS = 24 * 60 * 60 * 1000;
export async function reapStaleSkill(ownerId, row, now = Date.now(), { toUrl = clipUrlPair, outcome = skillJobOutcome } = {}) {
  const job = row && row.pending_skill_job ? String(row.pending_skill_job) : '';
  if (!job) return null;
  const t = row.pending_skill_at ? new Date(row.pending_skill_at).getTime() : NaN;
  const age = Number.isFinite(t) ? now - t : NaN;
  const list = Array.isArray(row.pending_skill_list) ? row.pending_skill_list : [];
  let why = '';
  if (job.startsWith(RESERVE_PREFIX)) {
    // 占位按理几秒内就换成真单号或退掉；时间记不得（NULL）的占位也当陈旧——正常流程里 reserveSkill 一定写了 pending_skill_at
    if (!Number.isFinite(age) || age > RESERVE_STALE_MS) why = 'reservation';
  } else if (Number.isFinite(age) && age > JOB_MAX_MS) {
    //   用户点完「开始做」去睡觉、第二天才打开，加工厂早做好的片被当过期扔掉、钱白花（10-19 图图 01:40 那单：01:57 加工厂就做完了，
    //   现在先问结局（先读桶里的状态文件、不叫醒加工厂；没有再问加工厂）：
    //     做好了 / 失败了 / 丢了 → 照常结账（settleFromStatus：写片、退没做好的、问候里说一声）；
    //     真的还在跑（超过整单上限还有心跳）→ 才算过期；问不到 → 先不动、下次再问，超过 24 小时才当丢了。
    const st = await outcome(job);
    if (st.state === 'succeeded' || st.state === 'failed' || st.state === 'lost') {
      const r = await settleFromStatus(row.id, job, st, toUrl);
      if (!(r && (r.settled || r.refunded))) return null; // 别处（轮询 / 再点 / 定时结账）先结了
      noteSkill('reaped', 'late_' + st.state);
      return { why: 'late_' + st.state, list, added: (r && r.added) || [] };
    }
    if (st.state === 'running') why = 'expired';
    else if (age > JOB_GIVEUP_MS) why = 'expired';
    else return null;
  }
  if (!why) return null;
  const r = await refundSkill(row.id, job);
  if (!r.refunded) return null; // 别处（轮询 / 再点）先结了
  noteSkill('reaped', why);
  // 问候里说一声：这次没学会、次数退回了、可以再试（和加工厂说失败那条同一句；一单只说一次，不等它、失败了不影响清理）
  noteSkillDone(ownerId, row.id, job, [], list).catch(() => {});
  return { why, list };
}

// 加工厂那头的结账（真单号）：每只宠物每 15 秒最多问一次（/api/me 一天会被打很多次，别次次去敲加工厂）。
const askedAt = new Map();
function kickSettle(row, toUrl) {
  const job = row && row.pending_skill_job ? String(row.pending_skill_job) : '';
  if (!job || job.startsWith(RESERVE_PREFIX)) return;
  const now = Date.now();
  if (now - (askedAt.get(job) || 0) < 15000) return;
  if (askedAt.size > 500) askedAt.clear();
  askedAt.set(job, now);
  // 超时 3 秒（原来 1.5 秒：加工厂冷启动先回 503，1.5 秒内等不到就判「联系不上」，睡着的加工厂永远结不了账）。不 await：不拖 /api/me。
  workerSkillStatus(job, 3000).then((st) => settleFromStatus(row.id, job, st, toUrl)).catch(() => {});
}

export async function readOwnerSkillRows(ownerId) {
  const { rows } = await sql`SELECT id, COALESCE(skill_gen_count,0) AS used, pending_skill_job, pending_skill_at, pending_skill_list, skill_free_n
    FROM pets WHERE owner_id = ${ownerId}::uuid`;
  return rows;
}

// /api/me 用：读这个人名下每只的技能记账 → 先清陈旧单（清了就重读一遍，同一次响应里额度和「学着呢」都是清完之后的）→ 对真单号去问加工厂结账。
export async function reconcileOwnerSkills(ownerId, toUrl) {
  let rows = await readOwnerSkillRows(ownerId);
  let reaped = false;
  const lateClips = []; // 这一次顺手结掉、而且真写进了片的宠物 id → /api/me 同一次响应里把它的 skillClips 换成新的（不然要等下一次 / 60 秒缓存过了才看得到）
  for (const r of rows) {
    if (!r.pending_skill_job) continue;
    try {
      const x = await reapStaleSkill(ownerId, r, Date.now(), { toUrl: toUrl || clipUrlPair });
      if (x) { reaped = true; if (x.added && x.added.length) lateClips.push(r.id); }
    } catch (e) { /* 清不掉就留着，下次 /api/me 再来 */ }
  }
  if (reaped) rows = await readOwnerSkillRows(ownerId);
  for (const r of rows) kickSettle(r, toUrl);
  rows.lateClips = lateClips;
  return rows;
}

// 以前结账只在两处发生：/api/me（用户打开小程序）和前端轮询 /api/genai/task（用户正开着那一页）。用户点完就走、几天不来，
//   做好的片就一直挂着（3 小时以后还会被上面那条当过期——那条已改成先问结局）；以后「学会了推微信」也得等他自己打开才推得出去。
// 这里把所有在飞的单扫一遍：占位过期的退；真单号先问结局（读桶、不叫醒加工厂）→ 做好 / 失败 / 丢了照常结账；
//   还在跑的不动；超过 3 小时的走 reapStaleSkill（同一套「先问结局」）。每一单的结账都带「pending 还是这一单」的守卫，和 /api/me、轮询谁先谁结、只结一次。
// 谁调：每天 20:00 那条提醒任务顺手跑一次（兜底）+ /api/cron/settle-skills（手动 / 以后的定时器）。
export async function sweepPendingSkills({ now = Date.now(), limit = 40, toUrl = clipUrlPair, outcome = skillJobOutcome, batch = 8 } = {}) {
  const { rows } = await sql`
    SELECT id, owner_id, pending_skill_job, pending_skill_at, pending_skill_list
    FROM pets WHERE pending_skill_job IS NOT NULL
    ORDER BY pending_skill_at ASC NULLS FIRST LIMIT ${limit}`;
  const out = { scanned: rows.length, settled: 0, reaped: 0, running: 0, unknown: 0 };
  const one = async (row) => {
    const job = String(row.pending_skill_job);
    const t = row.pending_skill_at ? new Date(row.pending_skill_at).getTime() : NaN;
    const age = Number.isFinite(t) ? now - t : NaN;
    try {
      if (job.startsWith(RESERVE_PREFIX) || (Number.isFinite(age) && age > JOB_MAX_MS)) {
        const r = await reapStaleSkill(row.owner_id, row, now, { toUrl, outcome });
        if (!r) { out[job.startsWith(RESERVE_PREFIX) ? 'running' : 'unknown'] += 1; return; }
        out[String(r.why).startsWith('late_') ? 'settled' : 'reaped'] += 1;
        return;
      }
      const st = await outcome(job);
      if (st.state === 'succeeded' || st.state === 'failed' || st.state === 'lost') {
        const r = await settleFromStatus(row.id, job, st, toUrl);
        if (r && (r.settled || r.refunded)) out.settled += 1;
        return;
      }
      out[st.state === 'running' ? 'running' : 'unknown'] += 1;
    } catch (e) { out.unknown += 1; }
  };
  for (let i = 0; i < rows.length; i += batch) await Promise.all(rows.slice(i, i + batch).map(one));
  noteSkill('sweep', out);
  return out;
}

// 派出去之后把占位换成真单号：写不上就再试（最多 3 次，隔 250ms）。原来写不上只吞掉（注释写「宁可白送」）——
//   加工厂在白跑一单、我们这边却当没派出去，占位 2 分钟后被退掉，做好的片子对不上号、一段都落不了库。
export async function commitSkillWithRetry(petId, token, jobId, { commit = commitSkill, tries = 3, delayMs = 250 } = {}) {
  for (let i = 1; i <= tries; i++) {
    try { if (await commit(petId, token, jobId)) return true; return false; } // 返回 false＝占位已经不是这个 token（被别处清了），重试没用
    catch (e) { if (i < tries) await new Promise((r) => setTimeout(r, delayMs)); }
  }
  noteSkill('commitFail');
  return false;
}
