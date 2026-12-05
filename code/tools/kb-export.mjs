// tools/kb-export.mjs — 把知识库词条导成【人能读、能批注】的两份文件。
//   跑法：node tools/kb-export.mjs   → 输出到 output/kb-review/
//
//   两份产物：
//     · 词条清单.csv  —— 带 UTF-8 BOM，Excel/Numbers 双击直接打开不乱码，最后一列留空给批注
//     · 词条清单.html —— 能在手机上翻的浏览版（按类别分组、可搜索、三色灯标色）
//   ⚠️ 这是【导出】不是【录入】：改内容一律改 lib/kb/entries/*.js，再重跑本脚本。
//     别在 CSV 里改完就以为生效了——那份是给人看的快照。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL, stats } from '../lib/kb/index.js';
import { SOURCES } from '../lib/kb/sources.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'output', 'kb-review');
fs.mkdirSync(OUT, { recursive: true });

const TOPIC_CN = {
  rookie: '新手入门', feeding: '喂养营养', routine: '疫苗驱虫绝育',
  behavior: '行为问题', emergency: '紧急情况', species: '猫狗差异', breed: '品种专属',
};
const LEVEL_CN = { green: '绿灯·直接答', amber: '黄灯·给原则不给配方', red: '红灯·只分诊不诊断' };
const SPECIES_CN = { cat: '猫', dog: '狗', both: '猫狗通用' };

// ── CSV ────────────────────────────────────────────────────────────────
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const header = ['类别', '适用', '安全等级', '这条回答什么问题', '要点（AI 会用自己的口吻讲出来）', '资料来源', '兽医审核', '你的批注'];
const rows = ALL.map((e) => [
  TOPIC_CN[e.topic] || e.topic,
  SPECIES_CN[e.species] || e.species,
  LEVEL_CN[e.level] || e.level,
  e.q,
  (e.facts || []).map((f, i) => `${i + 1}. ${f}`).join('\n') + (e.caution ? `\n⚠️ ${e.caution}` : ''),
  (e.source || []).map((s) => (SOURCES[s] ? SOURCES[s].name : s)).join('；'),
  e.reviewed ? '已审' : '待审',
  '',
]);
const csv = '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
fs.writeFileSync(path.join(OUT, '养宠知识词条清单.csv'), csv, 'utf8');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const byTopic = {};
for (const e of ALL) (byTopic[e.topic] = byTopic[e.topic] || []).push(e);
const order = ['rookie', 'feeding', 'routine', 'behavior', 'emergency', 'species', 'breed'];
const s = stats();

const sections = order.filter((t) => byTopic[t]).map((t) => `
  <section class="topic" data-topic="${t}">
    <h2>${TOPIC_CN[t]} <span class="cnt">${byTopic[t].length} 条</span></h2>
    ${byTopic[t].map((e) => `
      <article class="card lv-${e.level}" data-text="${esc(e.q + ' ' + (e.keywords || []).join(' '))}">
        <div class="chead">
          <span class="lv">${LEVEL_CN[e.level].split('·')[0]}</span>
          <span class="sp">${SPECIES_CN[e.species]}</span>
          <h3>${esc(e.q)}</h3>
        </div>
        <ul>${(e.facts || []).map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
        ${e.caution ? `<p class="caution">${esc(e.caution)}</p>` : ''}
        <p class="src">来源：${(e.source || []).map((x) => esc(SOURCES[x] ? SOURCES[x].name : x)).join('；')}　·　<span class="rv">${e.reviewed ? '已经兽医审核' : '待兽医审核'}</span></p>
      </article>`).join('')}
  </section>`).join('');

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Moodmold 养宠知识词条 · 首批 ${s.total} 条</title>
<style>
:root{--ink:#2c2536;--sub:#7b7290;--line:#eae5f2;--bg:#faf8fc;--card:#fff;--green:#3fa66f;--amber:#c98a1e;--red:#d0453f}
@media (prefers-color-scheme:dark){:root{--ink:#ece8f4;--sub:#a79fbc;--line:#332c40;--bg:#191522;--card:#221d2e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB",sans-serif}
.wrap{max-width:860px;margin:0 auto;padding:28px 18px 80px}
h1{font-size:22px;margin:0 0 6px}.lead{color:var(--sub);margin:0 0 18px;font-size:14px}
.legend{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px}
.legend span{font-size:12px;padding:4px 10px;border-radius:99px;border:1px solid var(--line);background:var(--card)}
#q{width:100%;padding:11px 14px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);font-size:15px;margin-bottom:8px}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:20px}
.tab{font-size:13px;padding:6px 12px;border-radius:99px;border:1px solid var(--line);background:var(--card);color:var(--sub);cursor:pointer}
.tab.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}
h2{font-size:17px;margin:26px 0 12px;padding-bottom:8px;border-bottom:1px solid var(--line)}
.cnt{font-size:12px;color:var(--sub);font-weight:400}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin-bottom:10px}
.card.lv-amber{border-left:3px solid var(--amber)}.card.lv-red{border-left:3px solid var(--red)}.card.lv-green{border-left:3px solid var(--green)}
.chead{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.chead h3{font-size:15.5px;margin:0;flex:1 1 100%;order:3}
.lv,.sp{font-size:11px;padding:2px 8px;border-radius:99px;background:var(--bg);color:var(--sub)}
.lv-red .lv{color:var(--red)}.lv-amber .lv{color:var(--amber)}.lv-green .lv{color:var(--green)}
ul{margin:10px 0 0;padding-left:20px}li{margin:5px 0;color:var(--ink)}
.caution{margin:10px 0 0;padding:9px 12px;background:rgba(208,69,63,.08);border-radius:9px;font-size:13.5px}
.src{margin:10px 0 0;font-size:12px;color:var(--sub)}
.rv{color:var(--amber)}
.hide{display:none}
</style></head><body><div class="wrap">
<h1>养宠知识词条 · 首批 ${s.total} 条</h1>
<p class="lead">这些是 AI 回答养宠问题时会查的资料。它不会照念，而是用你家宝贝的口吻讲出来。<br>
读的时候只看一件事：<strong>这条说得对不对、够不够实用</strong>。觉得不对的地方告诉我，我改。</p>
<div class="legend">
  <span style="color:var(--green)">绿灯 = 直接答</span>
  <span style="color:var(--amber)">黄灯 = 给原则不给配方</span>
  <span style="color:var(--red)">红灯 = 只判断急不急，一律让去看兽医</span>
</div>
<input id="q" placeholder="搜一下，比如：自制、疫苗、乱尿、中暑…">
<div class="tabs"><button class="tab on" data-t="all">全部 ${s.total}</button>${order.filter((t) => byTopic[t]).map((t) => `<button class="tab" data-t="${t}">${TOPIC_CN[t]} ${byTopic[t].length}</button>`).join('')}</div>
${sections}
</div><script>
var q=document.getElementById('q'),tabs=[].slice.call(document.querySelectorAll('.tab')),cur='all';
function apply(){var kw=q.value.trim().toLowerCase();
[].forEach.call(document.querySelectorAll('.topic'),function(sec){
  var onTopic=(cur==='all'||sec.dataset.topic===cur),any=false;
  [].forEach.call(sec.querySelectorAll('.card'),function(c){
    var ok=onTopic&&(!kw||(c.dataset.text+' '+c.textContent).toLowerCase().indexOf(kw)>=0);
    c.classList.toggle('hide',!ok); if(ok)any=true;});
  sec.classList.toggle('hide',!any);});}
q.addEventListener('input',apply);
tabs.forEach(function(b){b.addEventListener('click',function(){tabs.forEach(function(x){x.classList.remove('on')});b.classList.add('on');cur=b.dataset.t;apply();});});
</script></body></html>`;
fs.writeFileSync(path.join(OUT, '养宠知识词条清单.html'), html, 'utf8');

console.log(`导出完成 → ${OUT}`);
console.log(`  总计 ${s.total} 条：` + Object.entries(s.byTopic).map(([k, v]) => `${TOPIC_CN[k] || k} ${v}`).join('、'));
console.log('  · 养宠知识词条清单.csv（Excel 直接打开，最后一列留空给批注）');
console.log('  · 养宠知识词条清单.html（手机上能翻，可搜索可筛选）');
