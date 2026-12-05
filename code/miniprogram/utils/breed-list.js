// miniprogram/utils/breed-list.js — 品种选项（给建档确认屏和档案表单用）。**自动生成，勿手改。**
//   生成源 = lib/breed-care/_source/breeds.json（后端知识库同一份数据）。
//   🔴 为什么要生成而不是手写：以前 App 里有三份互相不一致的品种表（field-chips 各 10 个、
//      assistant 各 6-7 个、知识库 36 个），用户点得到的比知识库支持的少 16 种，点不到的只能靠
//      自由输入去撞。现在只有这一份，和后端知识库永远同步。
//   顺序：国内常见的排前面，其余按名字。DISPLAY = 界面上先露的 8 个，其余走「还有 N 种 ›」。

const DOG_BREEDS = ["泰迪（贵宾）", "柯基", "比熊", "博美", "金毛", "柴犬", "法斗", "迷你雪纳瑞", "拉布拉多", "边牧", "哈士奇", "中华田园犬", "可卡布", "美国可卡", "巴哥", "德国牧羊犬", "比格", "约克夏", "腊肠", "萨摩耶", "蝴蝶犬", "西高地白㹴", "阿拉斯加", "马尔济斯"];
const CAT_BREEDS = ["英国短毛猫", "布偶猫", "美国短毛猫", "中华田园猫", "暹罗猫", "加菲猫", "缅因猫", "苏格兰折耳", "孟加拉豹猫", "无毛猫", "波斯猫", "挪威森林猫"];

// 「不太确定 / 是串串」→ 落到田园犬/田园猫。这两条在知识库里【有内容】（混血健康要点、
//   体型不好预估、散养注意什么），不是给一个空档案，所以可以放心当兜底。
const UNSURE = { dog: '中华田园犬', cat: '中华田园猫' };
const UNSURE_LABEL = '不太确定，或者是串串';

function isCat(species) { const s = String(species || '').toLowerCase(); return s.indexOf('cat') >= 0 || s.indexOf('猫') >= 0; }
function breedsFor(species) { return isCat(species) ? CAT_BREEDS : DOG_BREEDS; }
function topBreeds(species, n) { return breedsFor(species).slice(0, n || 8); }
function unsureBreed(species) { return isCat(species) ? UNSURE.cat : UNSURE.dog; }

// 「不知道生日」的降级：给【具体值】不给区间。
//   🔴 区间是不能用的：'1-3 岁' 会被后端正则抠成上界 3 岁，'3-7 岁' 抠成 7 岁 —— 一只 3 岁的猫
//      会被判成老年并收到「安排老年体检」。具体值哪怕是估的也比区间准。（2026-08-13 实测修过）
const AGE_CHIPS = ['2 个月', '4 个月', '半岁', '1 岁', '2 岁', '3 岁', '5 岁', '8 岁', '10 岁以上'];
// 显示的字和存进去的值分开（2026-09-19 · petdata-9）：「半岁」里没有数字、「10 岁以上」带着「以上」
//   （后台 lib/reminders.ageInDays 把带「以上」的一律当区间 = 年龄不明），两档都被当成「年龄不知道」——
//   成长提醒收不到、品种手册还让去填生日、朋友主页没有年龄。按钮上的字照旧，存的换成读得出来的具体值。
//   🔴 别反过来去后台给「以上」开口子：那会把早期存下的「7 岁以上」这类区间也放回来。
//   这张表是手写的，不属于上面「自动生成」的那部分；存值（ageValueOf）和回显（ageChipOf）两处都要过它。
const AGE_CHIP_VALUE = { '半岁': '6 个月', '10 岁以上': '10 岁' };
function ageValueOf(chip) { const c = String(chip || ''); return AGE_CHIP_VALUE[c] || c; }
function ageChipOf(value) {
  const v = String(value || '');
  const hit = Object.keys(AGE_CHIP_VALUE).find((k) => AGE_CHIP_VALUE[k] === v);
  return hit || v;
}

module.exports = { DOG_BREEDS, CAT_BREEDS, AGE_CHIPS, UNSURE_LABEL, isCat, breedsFor, topBreeds, unsureBreed, ageValueOf, ageChipOf };
