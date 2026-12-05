#!/usr/bin/env node
/**
 * 布局体检 —— 专抓「肉眼一看就不对、但代码语法完全合法」的那类 UI bug。
 *
 *   本机开发者工具的截图接口是坏的，AI 看不见渲染结果，只能读代码。
 *   之前的检查器只查「类名有没有定义」，查不出「定义得对不对」——
 *   文字撑出按钮、按钮缩成一小块这类是**布局规则**错误，拼写检查抓不到。
 *
 * 跑法：node tools/check-layout.cjs [miniprogram 目录]
 *
 * 🔴 只报「几乎必然出问题」的，绝不报风格偏好——误报多了就没人看了。
 *   为此 R1 会**真的去 wxml 里找父容器**：只有当元素处在「按内容收缩」的父容器里
 *   （flex + align-items 非 stretch）时才报。普通块级父容器下按钮本来就撑满父宽，
 *   不给 padding 也不会出事（本仓大量既有按钮属于这种，早期版本误报了 30 处）。
 *
 * 三条规则：
 *   R1 收缩型父容器里的按钮，既没宽度也没左右 padding → 文字顶到边框上
 *      （tags 页 .tg-ghost 实拍到文字撑出边框）
 *   R2 原生 <button> 用的类没人管宽度 → 微信 button 自带 margin:auto，
 *      会缩成"刚好包住文字"再居中，看着像故意做窄的
 *      （invite-sheet .ivs-cta 实拍到，只有面板宽的 45%）
 *   R3 单行输入框给了上下 padding 却没固定 height → 微信裁字
 *      （本仓踩过两次，见 memory wechat-input-clips-text）
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] || path.join(__dirname, '..', 'miniprogram');
let issues = 0;

function walk(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const rel = (f) => f.split('/miniprogram/')[1] || f;

function parseRules(css) {
  const out = new Map();
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    for (const sel of m[1].split(',')) {
      const s = sel.trim();
      if (!s) continue;
      out.set(s, (out.get(s) || '') + ';' + m[2]);
    }
  }
  return out;
}
const has = (b, p) => new RegExp('(^|;|\\s)' + p + '\\s*:', 'i').test(b);
function hasSidePadding(b) {
  if (has(b, 'padding-left') || has(b, 'padding-right')) return true;
  const m = /(^|;|\s)padding\s*:([^;]+)/i.exec(b);
  if (!m) return false;
  const parts = m[2].trim().split(/\s+/);
  const lr = parts.length === 1 ? parts[0] : parts[1];
  return !/^0(px|rpx|%)?$/.test(lr);
}
const hasWidth = (b) => has(b, 'width') || has(b, 'max-width') || has(b, 'flex')
  || has(b, 'align-self') || /position\s*:\s*(absolute|fixed)/i.test(b);

// 父容器会让子元素「按内容收缩」吗？＝ display:flex 且 align-items 不是 stretch
// （flex 默认 align-items:stretch，那种情况下子元素会撑满交叉轴，不会收缩）
function shrinksChildren(b) {
  if (!/display\s*:\s*(inline-)?flex/i.test(b)) return false;
  const col = /flex-direction\s*:\s*column/i.test(b);
  const ai = /align-items\s*:\s*([a-z-]+)/i.exec(b);
  if (!col) return false;                       // 横排时子元素本来就按内容排，不算异常
  if (!ai) return false;                        // 没写 align-items → 默认 stretch → 撑满
  return !/stretch/i.test(ai[1]);
}

// 用栈解析 wxml，得到「每个 class → 它的祖先链（**从近到远**）」
// 🔴 顺序至关重要：决定子元素会不会收缩的是**最近的那个 flex 父容器**，不是父链上随便哪个。
//   早期版本用 Set 丢了顺序，于是把 .gen-fail-btn 误报了——它的直接父 .gen-fail-btns 写了
//   width:100%（子元素撑满、不收缩），只是更外面还有个竖排居中的 .gen-fail。
function parentMap(src) {
  const map = new Map();          // class -> [祖先 class]，index 0 最近
  const stack = [];
  const re = /<([a-zA-Z-]+)([^>]*?)(\/?)>|<\/([a-zA-Z-]+)>/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[4]) { stack.pop(); continue; }                       // 闭合标签
    const attrs = m[2] || '';
    const selfClose = m[3] === '/';
    const cm = attrs.match(/class="([^"]*)"/);
    const classes = cm ? cm[1].replace(/\{\{[^}]*\}\}/g, ' ').split(/\s+/).filter(Boolean) : [];
    if (classes.length) {
      const chain = [];
      for (let i = stack.length - 1; i >= 0; i--) for (const a of stack[i]) chain.push(a);
      for (const c of classes) if (!map.has(c)) map.set(c, chain);
    }
    if (!selfClose && !/^(image|input|icon|import|include)$/i.test(m[1])) stack.push(classes);
  }
  return map;
}

console.log('\n════ 布局体检 ════\n');

// ── R1：只报处在「收缩型父容器」里的按钮 ──
for (const wxml of walk(ROOT + '/pages', '.wxml').concat(walk(ROOT + '/components', '.wxml'))) {
  const wxss = wxml.replace(/\.wxml$/, '.wxss');
  if (!fs.existsSync(wxss)) continue;
  const rules = parseRules(strip(fs.readFileSync(wxss, 'utf8')));
  const parents = parentMap(fs.readFileSync(wxml, 'utf8'));

  for (const [cls, ancestors] of parents) {
    const body = rules.get('.' + cls);
    if (!body) continue;
    const looksButton = (has(body, 'height') || has(body, 'min-height'))
      && (/justify-content\s*:\s*center/i.test(body) || /text-align\s*:\s*center/i.test(body));
    if (!looksButton) continue;
    if (hasWidth(body) || hasSidePadding(body)) continue;
    // 只看**最近的那个 flex 祖先**：它决定子元素收不收缩。
    //   往外再遇到别的 flex 容器已经无关了（中间那层已经把宽度定死）。
    let shrunk = null;
    for (const a of ancestors) {
      const ab = rules.get('.' + a);
      if (!ab) continue;
      if (!/display\s*:\s*(inline-)?flex/i.test(ab)) continue;  // 不是 flex，继续往外找
      if (shrinksChildren(ab)) shrunk = a;                       // 最近的 flex 会收缩 → 有问题
      break;                                                     // 不管会不会收缩，找到最近的就停
    }
    if (!shrunk) continue;
    console.log(`  ⚠️  R1 ${rel(wxml)}  .${cls}`);
    console.log(`       在 .${shrunk}（竖排居中）里，自身既没宽度也没左右 padding → 文字会顶到边框`);
    issues++;
  }
}

// ── R2：原生 <button> 的宽度有没有人管（合并它身上所有类一起判） ──
for (const wxml of walk(ROOT + '/pages', '.wxml').concat(walk(ROOT + '/components', '.wxml'))) {
  const wxss = wxml.replace(/\.wxml$/, '.wxss');
  if (!fs.existsSync(wxss)) continue;
  const rules = parseRules(strip(fs.readFileSync(wxss, 'utf8')));
  const src = fs.readFileSync(wxml, 'utf8');
  for (const tag of (src.match(/<button\b[^>]*>/g) || [])) {
    const cm = tag.match(/class="([^"]*)"/);
    if (!cm) continue;
    const classes = cm[1].replace(/\{\{[^}]*\}\}/g, ' ').split(/\s+/).filter(Boolean);
    let merged = '';
    for (const c of classes) merged += (rules.get('.' + c) || '');
    if (!merged.trim() || hasWidth(merged)) continue;
    // 显式写了 padding:0 + margin:0 ＝ 作者明确表态「这就是个按内容宽的小按钮」，
    // 且已经把 <button> 的内置 padding/margin:auto 压住了 —— 不算漏，跳过。
    // （feed-panel 的 .pc-share 就是这种：动态里跟点赞并排的小图标按钮，本就该按内容宽。）
    if (/(^|;|\s)padding\s*:\s*0(;|\s|$)/i.test(merged) && /(^|;|\s)margin\s*:\s*0(;|\s|$)/i.test(merged)) continue;
    console.log(`  ⚠️  R2 ${rel(wxml)}  class="${classes.join(' ')}"`);
    console.log('       原生 <button> 没人管宽度 → 会缩成刚好包住文字再居中');
    issues++;
  }
}

// ── R3：单行输入框给了上下 padding 却没固定高度 ──
for (const wxml of walk(ROOT + '/pages', '.wxml').concat(walk(ROOT + '/components', '.wxml'))) {
  const wxss = wxml.replace(/\.wxml$/, '.wxss');
  if (!fs.existsSync(wxss)) continue;
  const rules = parseRules(strip(fs.readFileSync(wxss, 'utf8')));
  const src = fs.readFileSync(wxml, 'utf8');
  // 只看真正用在单行 <input> 上的类（textarea 允许上下 padding）
  const seen = new Set();   // 同一个类用在多个 input 上时只报一次
  for (const tag of (src.match(/<input\b[^>]*>/g) || [])) {
    const cm = tag.match(/class="([^"]*)"/);
    if (!cm) continue;
    for (const c of cm[1].replace(/\{\{[^}]*\}\}/g, ' ').split(/\s+/).filter(Boolean)) {
      if (seen.has(c)) continue;
      const body = rules.get('.' + c);
      if (!body || has(body, 'height')) continue;
      const m = /(^|;|\s)padding\s*:([^;]+)/i.exec(body);
      if (!m) continue;
      const parts = m[2].trim().split(/\s+/);
      if (parts.length >= 2 && !/^0(px|rpx|%)?$/.test(parts[0])) {
        console.log(`  ⚠️  R3 ${rel(wxml)}  .${c}`);
        console.log('       单行输入框有上下 padding 但没固定 height → 微信会裁掉文字');
        seen.add(c);
        issues++;
      }
    }
  }
}

console.log(issues ? `\n  共 ${issues} 处\n` : '  ✅ 三条规则全部通过\n');
process.exit(issues ? 1 : 0);
