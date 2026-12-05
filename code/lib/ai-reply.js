// lib/ai-reply.js —— 三个「问问 TA」（主人 assistant / 照护卡 boarding-assistant / 家人 family-assistant）共用的「别把元数据甩给用户」。
//
//   {"record":null,"memory":null,"goto":"breed","urgent":false,"topic":"breed","answered":true}
// 真因：约定是「只输出一个 JSON，正文放在 reply 里」，模型这回写成了「正文 + 后面跟一个【没有 reply】的元数据 JSON」。
//   JSON.parse 成功但 reply 是空 → 截断兜底找不到 "reply" → 最后一道兜底把整段原文（连 JSON）当回答给了出去。
// 这里给三条路：
//   splitTrailingJson：结尾那个元数据 JSON 拆出来（正文在它前面 / 后面），元数据照用；
//   metaTailStart：被截断、没有右花括号的半截元数据（{"record":null,"memo…）从哪儿开始，前面才是正文；
//   stripMetaTail：上面两样都去掉，只剩人话——最后兜底、以及洗手机传回来的历史消息都用它。

// 模型约定输出里会出现的字段（任何一个都算「这是我们的元数据」，不是正文里恰好有个花括号）
const META_KEYS = ['reply', 'record', 'memory', 'goto', 'urgent', 'topic', 'answered'];
const META_START = /\{\s*"(?:reply|record|memory|goto|urgent|topic|answered)"\s*:/;

// 去掉 ``` / ```json 围栏记号，只留里面外面的字（正文在围栏外、JSON 在围栏里时，两样都还在）
function unfence(s) {
  return String(s || '').replace(/```(?:json)?/gi, '');
}

function isMetaObject(j) {
  return !!j && typeof j === 'object' && !Array.isArray(j) && META_KEYS.some((k) => Object.prototype.hasOwnProperty.call(j, k));
}

// 找结尾那个合法的元数据 JSON。从最后一个 } 往左，逐个 { 试着整段 parse：
//   嵌套的 record:{kind,text} 从里面那个 { 起 parse 会失败（多一个 }），继续往左就拿到外层整个对象。
//   找到 → { json, before, after }（JSON 前后的文字）；找不到 → null。
//   opts.anyObject=true 时不要求带元数据字段（最后兜底清花括号用）。
function splitTrailingJson(text, opts) {
  const s = String(text || '');
  const end = s.lastIndexOf('}');
  if (end < 0) return null;
  const any = !!(opts && opts.anyObject);
  for (let i = end; i >= 0; i--) {
    if (s[i] !== '{') continue;
    let j;
    try { j = JSON.parse(s.slice(i, end + 1)); } catch (e) { continue; }
    if (any ? (j && typeof j === 'object') : isMetaObject(j)) {
      return { json: j, before: s.slice(0, i), after: s.slice(end + 1) };
    }
  }
  return null;
}

// 半截元数据从哪儿开始（被 max_tokens 砍断、没有右花括号的那种）；没有 → -1
function metaTailStart(text) {
  const m = META_START.exec(String(text || ''));
  return m ? m.index : -1;
}

// 只留人话：去围栏 → 去结尾完整的元数据 JSON（前后文字都留）→ 去半截的元数据 → 再去一次结尾任何花括号对象。
//   reply 字段本身就是正文的老格式（{"reply":"…"}）不在这里处理：调用方先走 JSON / 截断兜底，这里只管「没有 reply」的情形。
function stripMetaTail(text) {
  let s = unfence(text);
  const tail = splitTrailingJson(s);
  if (tail) s = (tail.before + ' ' + tail.after);
  const p = metaTailStart(s);
  if (p >= 0) s = s.slice(0, p);
  const anyTail = splitTrailingJson(s, { anyObject: true });
  if (anyTail && !anyTail.after.trim()) s = anyTail.before;
  return s.replace(/[ \t]+\n/g, '\n').trim();
}

// 截断兜底（2026-11-02 从 api/pet/assistant.js 原样挪来）：知识类回答变长后，更容易顶到 max_tokens 被砍在半路 → JSON.parse 必然失败，
//   旧逻辑会把 `{"reply":"半句话` 整串甩给用户看。这里手动把 reply 字符串抠出来（含转义），至少给到完整的前半段。
function extractReplyLoose(s) {
  const m = /"reply"\s*:\s*"/.exec(s);
  if (!m) return '';
  let i = m.index + m[0].length;
  let out = '';
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      const n = s[i + 1];
      if (n === undefined) break;
      if (n === 'n') out += '\n';
      else if (n === 't') out += '\t';
      else if (n === 'u') {
        const code = parseInt(s.slice(i + 2, i + 6), 16);
        if (!Number.isNaN(code)) out += String.fromCharCode(code);
        i += 4;
      } else out += n;
      i += 2;
      continue;
    }
    if (ch === '"') break;
    out += ch;
    i += 1;
  }
  return out.trim();
}

// 照护卡 / 家人两个助手的兜底（它们只要 reply 和几个简单字段，没有主人版那一套 record/memory/goto）：
//   结尾元数据 JSON（reply 有字用它，没有用前后文字）→ 截断的 {"reply":"半句 → 去掉尾巴的人话；一个字不剩 → ''。
//   返回 { reply, json }，json 是认出来的那个元数据对象（没有就 null），调用方从里面取 urgent / record。
function replyFromLooseOutput(raw) {
  const tail = splitTrailingJson(unfence(raw));
  if (tail) {
    const text = String(tail.json.reply || '').trim() || stripMetaTail(tail.before + '\n' + tail.after);
    if (text) return { reply: text, json: tail.json };
  }
  const loose = extractReplyLoose(String(raw || ''));
  if (loose) return { reply: loose, json: null };
  return { reply: stripMetaTail(raw), json: null };
}

export { META_KEYS, unfence, splitTrailingJson, metaTailStart, stripMetaTail, extractReplyLoose, replyFromLooseOutput };
