// lib/assistant-goto.js — 「AI 能把你带到那一页」的目的地白名单。
//   （藏在 养宠数据 → 往下滑第三组）。普通主人更找不到。而他会说的是一句人话：
//   「我把狗卖了，资料怎么给新主人？」——AI 接住这句、直接给个能点的按钮，
//   才是这个 AI 真正值钱的地方：**它是这个 App 唯一一个能用「说」来找东西的入口。**
//
//   🔒 为什么必须是白名单，不能让模型自由拼路径：
//     · 模型拼错一个字 = 用户点了跳到空白页（比没有按钮更糟）
//     · 模型可能拼出内部页面（管理后台/录入台），那是越权
//     · 有了 id 才能埋点，才知道哪条真被点了
//   加新目的地：在这里加一条，前端不用改（前端只认 id → 查这张表）。
//   页面挪了位置（比如 08-18 拆进分包 pkg-shop / pkg-social）这里要跟着改——写错不报错，只是按钮点了打不开；
//   scripts/test-page-paths.mjs 会拦。
//   ⚠️ 只放【主人自己用得上】的页。管理后台、录入台、审核台一律不进。

//   🔴 query 里的参数名必须是目标页 onLoad 真的会读的（2026-09-19 M-DEEPLINK · nav-3）：写了页面不认的参数不报错，
//     只是按钮落到页面默认那一屏——以前 health / lost 写的是 tab=health / tab=lost，档案页 onLoad 根本不读 tab，
//     「打开走失模式」落到总览、走失半屏没弹出来。现在用档案页一直认的 view=hdue（健康「要按时做的」那段）和 lost=1
//     （首页「电话公开中 · 去关掉」走的同一条）；宠物主页认 look=1（「我的」页「换 TA 的样子」走的同一条）。
//     这三个参数 1.2.2 正式版就认，老版本不用等发版。
//   🔴 changeLook 不许再指 /pages/candidate/candidate：那是出图之后的确认页，不带图进去显示的是官方咪咪，
//     点「就用这张」会用默认头像新建一只宠物。换样子的入口是宠物主页的「TA 的样子」半屏。
export const GOTO = {
  breed:     { page: '/pages/breed/breed',           label: '看 TA 的品种手册', needPet: true },
  petdata:   { page: '/pages/petdata/petdata',       label: '去照顾 TA',        needPet: true },
  health:    { page: '/pages/petdata/petdata',       label: '去记身体记录',     needPet: true, query: 'view=hdue' },
  transfer:  { page: '/pkg-shop/transfer/transfer',  label: '去交给新主人',     needPet: true },
  boarding:  { page: '/pkg-shop/boarding/boarding',  label: '去做寄养卡',       needPet: true },
  lost:      { page: '/pages/petdata/petdata',       label: '打开走失模式',     needPet: true, query: 'lost=1' },
  changeLook:{ page: '/pages/pet/pet',               label: '换 TA 的样子',     needPet: true, query: 'look=1' },
  claim:     { page: '/pages/claim/claim',           label: '用领取码接一只回家', needPet: false },
  quiz:      { page: '/pages/quiz/quiz',             label: '测测 TA 的性格',   needPet: true },
  shop:      { page: '/pages/shop/shop',             label: '看看能做点什么给 TA', needPet: false },
};

// 给模型看的那一段：只列 id 和「什么时候该给」，不给路径（路径是我们的事）。
export const GOTO_PROMPT = [
  '【带路】主人如果在问「怎么做某件事」，而这件事 App 里有专门的地方，就在 JSON 里多给一个 goto 字段（只给 id）。',
  '  goto 可选值，以及什么时候给：',
  '  · breed —— 问这个品种怎么养、要注意什么、该多久打理',
  '  · health —— 说到打了疫苗/驱虫/体重/生病，需要记一笔或查记录',
  '  · petdata —— 泛泛地要看/整理 TA 的资料',
  '  · transfer —— 要把 TA 转给别人（送养、卖出、换主人）',
  '  · boarding —— 出门要托人照看、找人喂',
  '  · lost —— TA 走丢了、想公开联系方式',
  '  · changeLook —— 想重画形象、觉得画得不像、想换一张',
  '  · quiz —— 想知道 TA 是什么性格',
  '  · shop —— 想给 TA 做点周边、实体的东西',
  '  · claim —— 手上有一串领取码，要把一只宠物接回家',
  '  ⚠️ 只在【真的对得上】时给。答不上或只是闲聊就【不要给】——给错一个按钮比不给更烦人。',
  '  ⚠️ 一次最多给一个。给了 goto，回复里就别再啰嗦「你可以去某某页面找找看」，按钮自己会说话。',
].join('\n');

export function resolveGoto(id, petId) {
  const g = GOTO[String(id || '').trim()];
  if (!g) return null;
  if (g.needPet && !petId) return null;
  const qs = [];
  if (g.needPet) qs.push('petId=' + encodeURIComponent(petId));
  if (g.query) qs.push(g.query);
  return { id, label: g.label, url: g.page + (qs.length ? '?' + qs.join('&') : '') };
}

export default { GOTO, GOTO_PROMPT, resolveGoto };
