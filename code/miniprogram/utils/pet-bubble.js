//
//   1 有人扫了身份牌 > 2 三天内到期或已过期的提醒 > 3 刚学会的本领 > 4 下午以后还没打的卡 > 5 家里人今天发的日常 / 点的心心
//   都没有 → 返回空，首页照旧说平常话（场景那句 / 待机自言自语 / 原来那套 AI 提醒）。
// 规矩：
//   · 句子是写好的模板填事实，不调 AI、不花钱，也不会说错话。
//   · 同一件事说过不再说：说过的记在本机（mm_bubble_said_<petId>），14 天后自动清掉。
//   · 一次只说一句（最多两行）；点 TA 换下一句（首页 onAct 里取队列下一条）。
//   · 不写宠物的名字（是 TA 自己在说），也不写「防走失 / 定位」这类词。
const KEEP_MS = 14 * 86400000;

function today() { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
function saidKey(petId) { return 'mm_bubble_said_' + petId; }
function readSaid(petId) {
  try {
    const m = wx.getStorageSync(saidKey(petId)) || {};
    const now = Date.now();
    Object.keys(m).forEach((k) => { if (now - Number(m[k] || 0) > KEEP_MS) delete m[k]; });
    return m;
  } catch (e) { return {}; }
}
function markSaid(petId, key) {
  if (!petId || !key) return;
  const m = readSaid(petId);
  m[key] = Date.now();
  try { wx.setStorageSync(saidKey(petId), m); } catch (e) {}
}

// 没打的卡，TA 怎么说（kind 同 lib/pet-checkins.js）
const UNDONE = { walk: '还没人带我出去玩呢', feed: '今天还没人喂我呢', litter: '我的猫砂盆还没铲呢', med: '今天的药还没吃呢' };
function hourOf(t) { const m = /^(\d{2}):/.exec(String(t || '')); return m ? Number(m[1]) : null; }

/**
 * @param {object} c
 *   petId · inbox：问候里属于这只、还没看过的那几条（type / id / text / subject）· due：assistant-hook.soonestDue 的结果
 *   newSkills：刚学会、还没点过的本领 · checkins：首页打卡格（label / done / who / time / doneWord / kind）· hour：现在几点
 * @returns {Array<{key,line,go,act,arg}>} 按先后排好，已经说过的去掉
 */
// 每一类固定的要紧程度（越小越要紧）。🔴 不能用「在这一次列表里排第几」：气泡先说了到期（那时问候还没回来、它排第 0），
//   问候回来后扫牌那件在新列表里也排第 0 → 「0 < 0」不成立，更要紧的扫牌顶不上去（10-12 截图自测抓到）。
const RANK = { scan: 0, due: 1, skill: 2, ck: 3, post: 4, heart: 4 };

function factsFor(c) {
  const out = [];
  const inbox = Array.isArray(c.inbox) ? c.inbox : [];
  const scan = inbox.find((x) => x.type === 'tag_scan');
  if (scan) out.push({ key: 'scan:' + scan.id, line: '刚有人扫了我的牌，快看看是谁', go: '问候 ›', act: 'inbox' });

  const due = c.due;
  if (due && typeof due.days === 'number' && due.days <= 3) {
    const what = due.name || due.tag || '';
    const line = due.days < 0 ? ('我的' + what + '过期 ' + (-due.days) + ' 天啦，记得带我去')
      : (due.days === 0 ? ('今天该' + what + '啦，别忘了我呀') : ('还有 ' + due.days + ' 天该' + what + '了……能不能不去呀'));
    out.push({ key: 'due:' + what + ':' + today(), line: line, go: '要按时做的 ›', act: 'due' });
  }

  const learned = (c.newSkills || [])[0];
  if (learned) out.push({ key: 'skill:' + learned, line: '我学会' + learned + '啦！点一下我做给你看', go: '', act: 'skill', arg: learned });

  if ((c.hour || 0) >= 14) {
    const list = Array.isArray(c.checkins) ? c.checkins : [];
    const todo = list.find((x) => !x.done && UNDONE[x.kind]);
    if (todo) {
      const did = list.find((x) => x.done && x.who && x.who !== '你');
      const h = did ? hourOf(did.time) : null;
      const pre = did ? (did.who + (h != null ? ' ' + h + ' 点' : '') + (did.doneWord || '做了') + '，') : '';
      out.push({ key: 'ck:' + todo.kind + ':' + today(), line: pre + UNDONE[todo.kind], go: '去记一下 ›', act: 'checkin' });
    }
  }

  const post = inbox.find((x) => x.type === 'family_post');
  if (post) {
    const who = String(post.text || '').split('发了一条')[0] || '家里人';
    const pic = post.subject && post.subject.image;
    out.push({ key: 'post:' + post.id, line: who + '刚' + (pic ? '发了一张我的照片' : '写了一条我的日常') + '，去看看？', go: '日常 ›', act: 'daily' });
  } else {
    const heart = inbox.find((x) => x.type === 'like' || x.type === 'comment');
    if (heart) out.push({ key: 'heart:' + heart.id, line: heart.type === 'like' ? '有人给我的日常点了心心' : '有人在我的日常下面说了句话', go: '日常 ›', act: 'daily' });
  }

  const said = readSaid(c.petId);
  return out.map((f) => Object.assign(f, { rank: RANK[f.key.split(':')[0]] })).filter((f) => !said[f.key]);
}

module.exports = { factsFor, markSaid };
