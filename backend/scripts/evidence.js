/**
 * 取证：起一个本机后端，发几组固定请求，把请求、原始响应、耗时和时间戳写成 JSON。
 *   node scripts/evidence.js <输出目录>
 * 证据 1：只改一项输入（避雷标签 / 想走多远），主推路线跟着变。
 * 证据 2：提醒引用市卫健委余杭机构快照的具体行，出户时段来自规定条文。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../app.js';

const OUT = process.argv[2];
if (!OUT) {
  console.error('用法：node scripts/evidence.js <输出目录>');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const TUANZI = { name: '团子', size: 'small', age_stage: 'adult', energy: 'high', social_battery: 'low', avoid_tags: ['large_dogs', 'crowds'], mbti_type: 'INFP', voice: '我闻东西慢，你别催我哦。' };
const AFTERNOON = '2026-12-07T16:10:00+08:00';

const server = await startServer({ port: 0 });

/** @param {string} label @param {Record<string, unknown>} body */
async function call(label, body) {
  const sentAt = new Date().toISOString();
  const t0 = performance.now();
  const res = await fetch(`${server.url}/api/agent/say`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const response = await res.json();
  return { label, endpoint: 'POST /api/agent/say', sent_at: sentAt, http_status: res.status, response_ms: Math.round((performance.now() - t0) * 10) / 10, request: body, response };
}
const main = (/** @type {any} */ r) => r.response.routes.find((x) => !x.alternate);

try {
  const a = await call('A 团子原档案：中等距离＋水边', { moment: 'outbound', profile: TUANZI, walk_distance: 'mid', prefer_water: true, now: AFTERNOON });
  const b = await call('B 只把避雷标签清空，其余不变', { moment: 'outbound', profile: { ...TUANZI, avoid_tags: [] }, walk_distance: 'mid', prefer_water: true, now: AFTERNOON });
  const c = await call('C 团子原档案：近一点', { moment: 'outbound', profile: TUANZI, walk_distance: 'short', now: AFTERNOON });
  const d = await call('D 只把想走多远改成远一点', { moment: 'outbound', profile: TUANZI, walk_distance: 'long', now: AFTERNOON });
  const pairs = [
    { changed: 'profile.avoid_tags：["large_dogs","crowds"] → []', from: a, to: b },
    { changed: 'walk_distance：short → long', from: c, to: d },
  ].map(({ changed, from, to }) => ({
    changed,
    main_route_before: `${main(from).id}（${main(from).name}）`,
    main_route_after: `${main(to).id}（${main(to).name}）`,
    changed_recommendation: main(from).id !== main(to).id,
    rule_steps_before: from.response.trace,
    rule_steps_after: to.response.trace,
  }));
  writeFileSync(join(OUT, '01-输入改变推荐.json'), JSON.stringify({ generated_at: new Date().toISOString(), summary: pairs, calls: [a, b, c, d] }, null, 2));

  const e = await call('E 下午 16:10 出门前', { moment: 'outbound', profile: TUANZI, walk_distance: 'short', now: AFTERNOON });
  const f = await call('F 出发：白鹭公园周边短线', { moment: 'departure', profile: TUANZI, route_id: 'route_bailu', now: AFTERNOON });
  const clinicFile = fileURLToPath(new URL('../../data/yuhang-official-clinics.json', import.meta.url));
  const clinicData = JSON.parse(readFileSync(clinicFile, 'utf8'));
  const used = e.response.evidence.clinic.used;
  const row = clinicData.records.findIndex((r) => r.name === used.name);
  writeFileSync(join(OUT, '02-数据支持提醒.json'), JSON.stringify({
    generated_at: new Date().toISOString(),
    chain: [
      {
        reminder: e.response.facts.find((x) => x.kind === 'clinic'),
        data_file: 'data/yuhang-official-clinics.json',
        data_row_index: row,
        data_row: clinicData.records[row],
        data_source: clinicData.source,
        query: e.response.evidence.clinic.query,
        matched_records: e.response.evidence.clinic.matched,
        departure_card: f.response.cards.find((x) => x.kind === 'clinic_nearby'),
      },
      {
        reminder: e.response.facts.find((x) => x.kind === 'rule'),
        input_now: AFTERNOON,
        rule: e.response.evidence.leash_hours,
        departure_card: f.response.cards.find((x) => x.kind === 'time_reminder'),
      },
    ],
    calls: [e, f],
  }, null, 2));

  for (const p of pairs) console.log(`${p.changed}：${p.main_route_before} → ${p.main_route_after}`);
  console.log(`门诊提醒用的是第 ${row} 行：${used.name}`);
  console.log(`写入 ${OUT}`);
} finally {
  await server.close();
}
