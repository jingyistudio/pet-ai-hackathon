// utils/social-demo.js — 广场「示例内容」本地兜底（执行端 A）。
// 用途：后端还没部署 / feed 为空时，先在开发者工具就能看到「宠物朋友圈」的真实效果（真实照片大图 + 标题 + 评论）。
//   · 只当【兜底】：一旦后端部署好、/api/posts 返回真实(含官方种子)动态，就不再展示 demo（feed 有内容优先真实）。
//   · 图片复用已打包的真实/日常照片（不新增包体）；一律标「官方示例」，不伪装真实用户（合规 E1）。
//   · 交互（赞/评论）在 demo 里只做本地演示、不落库；卡片/详情两处共用本文件的数据。
// 头像用各宠物 AI 形象；官方 3 只(mimi/puding/naitang)带 petId、点头像进访客主页（本地直出），
//   其余示例宠物 petId 留空＝头像不可点（没有主页可跳，详见下面豆豆/西西那段）。

const A = '/assets/';
const { OFFICIAL_PETS, canonicalId, personaLine } = require('./official-pets');

// 官方三只的性格串一律现拼、不手抄——手抄过一次就串了（咪咪曾被写成 ISFP，权威是 INFP）。
// 权威唯一出处 = utils/official-pets.js；那边改了这里自动跟上。
function officialPersona(id) {
  const p = OFFICIAL_PETS.find((x) => x.id === canonicalId(id));
  return p ? personaLine(p) : '';
}

// 豆豆 / 西西：示例内容里的两只，【没有任何主页可跳】——它们不在 OFFICIAL_PETS 也不在 LEGACY_ID_MAP，
//   后端同样没有这两条记录，之前带着 petId 'doudou'/'cici' 是死链（点头像会跳到一个拉不到的主页）。
//   故意留空 petId：feed-panel / post 的 onOpenPet 都有 `if (id)` 守卫，空串＝头像与名字不可点，安全。
//   性格串也去掉了 MBTI：ESFP / ISFP 都不在本产品的八型体系内（体系见 utils/personas.js），
//   显示一个不存在的类型比不显示更糟；保留原有的描述性称呼 + 已有的品种标签。
const DEMO_POSTS = [
  {
    id: 'demo-doudou', petId: '', petName: '豆豆', petAvatar: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/doudou-owner.jpg',
    persona: '柯基 · 吃货表演家', official: true, aigc: false,
    images: ['cloud://prod-example.7072-prod-example-0000000000/mp-assets/doudou-owner.jpg', 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/doudou-3.jpg', 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/doudou-2.jpg'], title: '这个笑容能治好一整天',
    text: '带豆豆出门，一路凑到镜头前对我笑，小短腿颠颠的。左右滑看更多～', tags: ['柯基', '日常'],
    timeText: '1 小时前', likes: 47, favs: 8, comments: 5,
  },
  {
    id: 'demo-cici', petId: '', petName: '西西', petAvatar: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/cici-owner.jpg',
    persona: '奶牛猫 · 慵懒观察家', official: true, aigc: false,
    images: ['cloud://prod-example.7072-prod-example-0000000000/mp-assets/cici-owner.jpg'], title: '奶牛猫的下午茶时间',
    text: '西西在黄地毯上摊成一块奶牛花纹，谁也别想打扰她的日光浴。', tags: ['奶牛猫', '晒太阳'],
    timeText: '3 小时前', likes: 33, favs: 5, comments: 3,
  },
  {
    id: 'demo-1', petId: 'mimi', petName: '咪咪', petAvatar: A + 'mimi-avatar.png',
    persona: officialPersona('mimi'), official: true, aigc: false,
    images: [A + 'mimi-real-sun.jpg'], title: '阳台上睡成一张饼的咪咪',
    text: '今天太阳好，咪咪在阳台睡成了一张饼，叫它吃饭都不带睁眼的。', tags: ['晒太阳', '猫'],
    timeText: '2 小时前', likes: 42, favs: 6, comments: 3,
  },
  {
    id: 'demo-2', petId: 'mimi', petName: '咪咪', petAvatar: A + 'mimi-avatar.png',
    persona: officialPersona('mimi'), official: true, aigc: false,
    images: [A + 'mimi-real-cozy.jpg'], title: '一到冬天就钻被窝不出来',
    text: '咪咪的固定工位就是我的被窝，喊都喊不动。', tags: ['日常'],
    timeText: '昨天', likes: 28, favs: 3, comments: 2,
  },
  {
    id: 'demo-3', petId: 'puding', petName: '布丁', petAvatar: A + 'avatar-pomeranian.png',
    persona: officialPersona('puding'), official: true, aigc: false,
    images: ['cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-park-v1.jpg'], title: '公园交到三个新朋友',
    text: '布丁跑两步就回头看我三次，确认妈妈还在才敢继续往前。', tags: ['遛狗'],
    timeText: '3 小时前', likes: 35, favs: 5, comments: 4,
  },
  {
    id: 'demo-4', petId: 'puding', petName: '布丁', petAvatar: A + 'avatar-pomeranian.png',
    persona: officialPersona('puding'), official: true, aigc: false,
    images: ['cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-cafe-v1.jpg'], title: '咖啡馆当了一下午团宠',
    text: '谁来都先撒娇贴一贴，社牛本牛。', tags: ['日常'],
    timeText: '昨天', likes: 19, favs: 2, comments: 1,
  },
  {
    id: 'demo-5', petId: 'naitang', petName: '奶糖', petAvatar: A + 'avatar-yorkie.png',
    persona: officialPersona('naitang'), official: true, aigc: false,
    images: ['cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-park-clover-v2.jpg'], title: '研究了一下午这片草地的秘密',
    text: '鬼点子大王的午后，闻了一路。', tags: ['日常'],
    timeText: '5 小时前', likes: 23, favs: 4, comments: 2,
  },
  {
    id: 'demo-6', petId: 'naitang', petName: '奶糖', petAvatar: A + 'avatar-yorkie.png',
    persona: officialPersona('naitang'), official: true, aigc: false,
    images: ['cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-street-route-v2.jpg'], title: '发现一条新路线，已记下',
    text: '散步侦探上线，街角那条小路以后就走这边。', tags: ['遛狗'],
    timeText: '2 天前', likes: 14, favs: 1, comments: 1,
  },
];

const DEMO_COMMENTS = {
  'demo-doudou': [
    { id: 'c1', name: '咪咪妈', avatar: A + 'mimi-avatar.png', text: '这也太会营业了吧，笑得好治愈', timeText: '刚刚', mine: false },
    { id: 'c2', name: '奶糖的铲屎官', avatar: A + 'avatar-yorkie.png', text: '柯基的小短腿永远的神', timeText: '半小时前', mine: false },
  ],
  'demo-cici': [
    { id: 'c1', name: '布丁贴贴', avatar: A + 'avatar-pomeranian.png', text: '奶牛花纹好漂亮！慵懒本懒', timeText: '1 小时前', mine: false },
  ],
  'demo-1': [
    { id: 'c1', name: '奶糖的铲屎官', avatar: A + 'avatar-yorkie.png', text: '这也太治愈了，我家的也爱晒太阳', timeText: '1 小时前', mine: false },
    { id: 'c2', name: '豆豆爸', avatar: A + 'avatar-pomeranian.png', text: '睡成一张饼哈哈哈太可爱', timeText: '1 小时前', mine: false },
    { id: 'c3', name: '大橘很忙', avatar: A + 'mimi-avatar.png', text: '猫就是液体没错了', timeText: '30 分钟前', mine: false },
  ],
  'demo-3': [
    { id: 'c1', name: '咪咪妈', avatar: A + 'mimi-avatar.png', text: '回头看三次这段太真实了', timeText: '2 小时前', mine: false },
    { id: 'c2', name: 'Momo', avatar: A + 'avatar-yorkie.png', text: '社牛！我家的见人就躲', timeText: '2 小时前', mine: false },
    { id: 'c3', name: '豆豆爸', avatar: A + 'avatar-pomeranian.png', text: '求公园定位，也想带崽去', timeText: '1 小时前', mine: false },
    { id: 'c4', name: '奶糖的铲屎官', avatar: A + 'avatar-yorkie.png', text: '布丁好乖', timeText: '1 小时前', mine: false },
  ],
  'demo-5': [
    { id: 'c1', name: '布丁贴贴', avatar: A + 'avatar-pomeranian.png', text: '奶糖的表情好有故事感', timeText: '3 小时前', mine: false },
    { id: 'c2', name: '咪咪妈', avatar: A + 'mimi-avatar.png', text: '鬼点子大王名不虚传', timeText: '2 小时前', mine: false },
  ],
};

// 「动态宫格」兜底照片（仅开发/体验版预览用；正式版不兜底，见 visitor.loadPetPosts）。
// 🔴 只认【明确的示例 petId 白名单】，绝不按宠物名字匹配（2026-08-07 修）：
//   旧版按名字兜底（咪咪 / 豆豆 / 西西 / cici / 布丁 / 奶糖），而「咪咪」是极常见的猫名——
//   真实用户建一只叫咪咪的猫，打开自己主页就看到陌生人的照片，这是会吓到人的隐私事故。
//   口径与 pages/pet-daily 一致：官方三只走 official-pets.js 的 MOMENTS 精选照，
//   其余任何宠物一律为空（宁可空着，也绝不往用户的主页里塞别人的照片）。
//   ⚠️ 别把不带 petId 的示例宠物（豆豆 / 西西）放回来：它们没有主页、没有 id，无法安全归属给谁。
const PET_DEMO_POSTS = {
  'off-mimi': [
    { id: 'pd-mimi1', images: [A + 'mimi-real-sun.jpg'], title: '阳台上睡成一张饼', text: '今天太阳好，咪咪在阳台睡成一张饼，叫它吃饭都不带睁眼的', likes: 42, aigc: false },
    { id: 'pd-mimi2', images: [A + 'mimi-real-face.jpg'], title: '发呆也要发得很认真', text: '窗边发了一下午呆，小诗人的世界谁懂', likes: 36, aigc: false },
    { id: 'pd-mimi3', images: [A + 'mimi-real-cozy.jpg'], title: '一到冬天就钻被窝', text: '咪咪的固定工位就是我的被窝，喊都喊不动', likes: 28, aigc: false },
  ],
};
// 入参必须是 petId（老 id 'mimi' 会被 canonicalId 归一到 'off-mimi'）。
//   ⚠️ 目前三处调用方（visitor / pet / pet-daily）传的仍是宠物名字 → 一律取不到、返回空数组，
//   这正是我们要的安全结果；哪天想在开发版恢复预览，把调用方改成传 petId 即可，别改回按名字匹配。
function demoPetPosts(petId) {
  const key = canonicalId(String(petId || '').trim());
  return (PET_DEMO_POSTS[key] || []).map((p) => Object.assign({}, p));
}

function demoFeed() {
  return DEMO_POSTS.map((p) => Object.assign({
    favs: 0, liked: false, faved: false, mine: false, statusLabel: '',
  }, p));
}

function demoPost(id) {
  const post = DEMO_POSTS.find((p) => p.id === id);
  if (!post) return null;
  return {
    post: Object.assign({ favs: post.favs || 0, liked: false, faved: false, mine: false }, post),
    comments: (DEMO_COMMENTS[id] || []).map((c) => Object.assign({}, c)),
  };
}

module.exports = { demoFeed, demoPost, demoPetPosts };
