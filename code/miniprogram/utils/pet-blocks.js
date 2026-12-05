// 主页装修「积木块」解析器（owner 宠物房 与 visitor 主页共用，保证两边显示同一套内容）。
// 核心红线：只把「存储布局」[{id,type,size,postId?}] + 宠物【实时字段】拼成展示块，绝不存内容快照——
//   内容(宣言/心情/性格/标签)始终读当前真实字段，改了主页其它地方会自动同步，不显示旧值。
//   例外=link(社交主页链接)：这块内容没有别处的"真实字段"可读，块本身就是唯一出处，故内容直接存在布局项上
//   (platform/label/value)，服务端 resolveHomeLayout 原样透传，两端 resolveBlocks 都直接读 b.* 不查 ctx。
// 组件是「纯展示 + 手势引擎」，领域数据组装留在这（页面侧），两页复用同一组件。
//
// 展示块形状：{ id, type, size, icon, title, sub, img, badge, badgeColor, ph }
//   ph=true：title 是编辑态占位文案(不是真内容)，组件把它弱化显示；纯显示层，绝不落库。
//   type: declaration(一句话宣言) | photo(照片) | persona(性格) | mood(心情) | tags(标签)
//         | link(社交主页链接·小红书/Instagram/网站等) | signatureMove(招牌动作·向后兼容)
//   size: s11(1×1) | s21(2×1 宽) | s12(1×2 高) | s22(2×2 大)

const ICON = {
  declaration: '/assets/icons/message.svg',
  signatureMove: '/assets/icons/paw.svg',
  persona: '/assets/icons/dna.svg',
  mood: '/assets/icons/mood-happy.svg',
  tags: '/assets/icons/star.svg',
  photo: '/assets/icons/camera.svg',
  bio: '/assets/icons/book.svg',
};
// 每种模块的专属「软光底纹」（2026-07-19 v7）：暖白卡面 + 极淡轨道/光晕，一种块一张，绝不共用一张泛黄底。
//   性格=淡紫同心轨道 / 心情=中央奶杏光晕 / 悄悄话=浅桃椭圆轨道；照片/标签/链接不铺底纹（各有说明）。
//   组件把它当卡片最底层背景铺（cover+center），文字永远压在上层。
const SKIN = {
  persona: '/assets/soft-light/blocks/persona-orbit-v1.jpg',
  mood: '/assets/soft-light/blocks/mood-halo-v1.jpg',
  declaration: '/assets/soft-light/blocks/quote-orbit-v1.jpg',
};
// 每个块左上角那行安静的小标签（软光主页视觉稿的块名）。改这里 = 改主人页和访客页两边，天然同步。
const SUB = { signatureMove: '招牌动作', persona: '性格', mood: '今天的心情', tags: 'TA 的小标签', declaration: '一句悄悄话', photo: '照片故事', bio: '灵魂小传' };
// 编辑态空块的占位文案（只是显示层的邀请语，绝不写进真实字段、不落库；展示态空块照旧整块隐藏）
// 写法：一句 TA 自己会问的话，不是「请填写XX」。空位是邀请，不是待办。
const PLACEHOLDER = {
  declaration: 'TA 会怎么跟朋友介绍自己？',
  signatureMove: 'TA 有什么招牌小动作？',
  bio: 'TA 有什么故事？',
  persona: 'TA 是什么性子？',
  mood: 'TA 今天心情怎么样？',
  tags: '用三个词形容 TA',
  photo: 'TA 最好看的一张在哪？',
};
// 可添加的「内容型」块 —— 与主页对访客展示的字段一致（照片/链接单独处理，不进这张通用列表）
//   2026-07-26 补进 bio（灵魂小传）：这个字段一直有输入框、一直在往库里写，
//   却没有任何地方能摆到主页上——主人自己都只能在编辑抽屉的输入框里看到它。
//   ⚠️ signatureMove（招牌动作）**故意还没进这张表**：api/pet/public.js 至今不返回它
//   （visitor.js 那边是写死的空串），现在放进来的话，主人摆上去、朋友那边整块悄悄消失，
//   正好又是「填了没人看」。等第二刀让公开接口带上它，再和 visitor 的 ctx 一起接。
const ADDABLE = [
  { type: 'declaration', label: '一句话宣言' },
  { type: 'persona', label: '性格报告' },
  { type: 'mood', label: '今日心情' },
  { type: 'tags', label: '性格标签' },
  { type: 'bio', label: '灵魂小传' },
];

// 「社交主页链接」预设平台——不用商标 logo(避免商标问题)，用色块+简称徽标，跟本项目"线性图标+无 emoji"的调性一致。
//   value=账号名/网址(纯文本)，微信小程序打不开外部链接/App，点开是「复制 + 提示去对应 App 打开」。
const LINK_PLATFORMS = [
  { key: 'xhs', label: '小红书', badge: '小红', color: '#FF2442', placeholder: '账号名，如 @咪咪的日常' },
  { key: 'ins', label: 'Instagram', badge: 'IG', color: '#C13584', placeholder: '账号名，如 @mimi_daily' },
  { key: 'weibo', label: '微博', badge: '微博', color: '#E6162D', placeholder: '账号名' },
  { key: 'douyin', label: '抖音', badge: '抖音', color: '#1A1A1A', placeholder: '账号名' },
  { key: 'site', label: '网站', badge: '链接', color: '#6E5AAE', placeholder: '网址，如 https://…' },
];
function linkPreset(key) { return LINK_PLATFORMS.find((p) => p.key === key) || LINK_PLATFORMS[0]; }

// 按类型从「实时字段」ctx 取当前内容文本（空串=当前没这项内容）
function contentTitle(type, ctx) {
  ctx = ctx || {};
  switch (type) {
    case 'declaration': return String(ctx.declaration || '').trim();
    case 'signatureMove': return String(ctx.signatureMove || '').trim();
    case 'bio': return String(ctx.bio || '').trim();
    case 'persona': return [ctx.persona && ctx.persona.type, ctx.persona && ctx.persona.name].filter(Boolean).join(' · ');
    case 'mood': return String(ctx.moodWord || '').trim();
    case 'tags': return (ctx.tags || []).filter(Boolean).join(' · ');
    default: return '';
  }
}

// 布局 + 实时字段 → 展示块数组。
//   opts.keepEmpty=true(编辑态)：内容为空的块保留占位，主人能看到并删除/等填内容；
//   默认(展示态/访客)：内容为空的块悄悄丢掉，绝不露空块/占位文案。
//   photo 块：优先用块自带 img(visitor 服务端已按白名单解析好)，否则按 postId 从 ctx.photoById 取(owner 端本地动态)。
function resolveBlocks(layout, ctx, opts) {
  opts = opts || {}; ctx = ctx || {};
  const out = [];
  (Array.isArray(layout) ? layout : []).forEach((b) => {
    if (!b || !b.id || !b.type) return;
    const size = b.size || 's11';
    if (b.type === 'photo') {
      let img = b.img || '';
      let pending = false; // 图还没过内容安全审核（朋友暂时看不到）——只在 owner 装修态从 ctx.photoById 取，透传给组件叠角标
      if (!img && ctx.photoById && b.postId) { const p = ctx.photoById[b.postId]; if (p) { img = p.img; pending = !!p.pending; } }
      if (!img && !opts.keepEmpty) return; // 帖子已下架/未过审/本地没这张 → 展示态悄悄消失
      // postId 透传给组件：访客点这张照片要能进到「那条动态」（它本来就在布局里，不是内容快照）。
      out.push({ id: b.id, type: 'photo', size, img, pending, postId: b.postId || '', icon: ICON.photo, title: String(b.title || b.text || ''), sub: SUB.photo });
      return;
    }
    if (b.type === 'link') {
      const value = String(b.value || '').trim();
      if (!value && !opts.keepEmpty) return; // 还没填账号/网址 → 展示态悄悄消失，不给访客看半成品
      const preset = linkPreset(b.platform);
      out.push({
        id: b.id, type: 'link', size,
        title: String(b.label || preset.label).trim() || preset.label,
        sub: preset.label, badge: preset.badge, badgeColor: preset.color, value,
      });
      return;
    }
    let title = contentTitle(b.type, ctx);
    let ph = false; // 占位标记只活在展示块上（组件弱化显示），布局落库时组件只回 {id,type,size}，不会带出去
    if (!title) { if (!opts.keepEmpty) return; title = PLACEHOLDER[b.type] || ''; ph = true; }
    const block = { id: b.id, type: b.type, size, icon: ICON[b.type] || ICON.declaration, title, sub: SUB[b.type] || '', ph, skin: SKIN[b.type] || '' };
    // 软光主页要把内容拆开排版，故在 title(单行合并串·拖拽克隆仍用它) 之外再给几个纯显示字段：
    //   persona → 代号大字 + 人格名；tags → 一颗一颗的胶囊。都还是每次从实时字段现算，「不存内容快照」红线不变。
    if (b.type === 'persona' && !ph) {
      block.code = String((ctx.persona && ctx.persona.type) || '').trim();
      block.name2 = String((ctx.persona && ctx.persona.name) || '').trim();
    }
    if (b.type === 'tags' && !ph) block.chips = (ctx.tags || []).filter(Boolean).map((t) => String(t));
    out.push(block);
  });
  return out;
}

// 「加块」面板可选的内容型块：有真实内容、且当前布局里还没放过的（每种内容型只放一个）。照片单独在页面侧处理。
function availableAddTypes(ctx, layout) {
  const used = {};
  (Array.isArray(layout) ? layout : []).forEach((b) => { if (b && b.type) used[b.type] = true; });
  const list = [];
  ADDABLE.forEach((o) => { if (!used[o.type] && contentTitle(o.type, ctx)) list.push(o); });
  return list;
}

// 首次进「装修」而布局为空时的起手默认摆法。
//   竞品经验：空画布=表达欲熄火，所以对空字段也给一套有成品感的摆法——宣言/性格/心情固定占位：
//   persona(AI 初判一定有内容)做大块主视觉，declaration/mood 即使为空也放(编辑态显示占位邀请语、
//   展示态空块照旧整块隐藏，「不存内容快照」红线不变)。photo 没有 postId 绝不放(白名单红线)。
function defaultLayout(ctx) {
  const L = []; let n = 0;
  const base = Date.now().toString(36);
  const push = (type, size) => { L.push({ id: 'b' + base + (n++), type, size }); };
  push('declaration', 's21');
  push('persona', 's22');
  // mood 只在主人真选过心情时才摆（2026-07-29 修 bug1）：以前无条件摆，主人没选过心情时
  //   contentTitle 返回空、这块在主人自己端整块隐藏(他从没见过)；但后端 moodWordOf('')
  //   兜底成"开朗"，朋友却看得到「今天的心情 · 开朗」——一句主人从没说过的话。
  if (contentTitle('mood', ctx)) push('mood', 's11');
  if (contentTitle('tags', ctx)) push('tags', 's11');
  return L;
}

module.exports = { resolveBlocks, availableAddTypes, defaultLayout, contentTitle, ICON, LINK_PLATFORMS, linkPreset };
