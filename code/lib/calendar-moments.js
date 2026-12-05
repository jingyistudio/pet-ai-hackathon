// lib/calendar-moments.js — 主动提醒第一期「今天值得开口的日子」：节气 + 法定节假日 + 宠物生日。
//
// 【先理解这件事，再改这个文件】
//   这里只回答两件事：① 某一天是不是「值得开口的日子」② 对这一家的哪只、说什么。
//   发不发、一周最多几条、三天内收过别的就让路——都在 api/cron/send-reminders.js 那一段，别在这里再写一套。
//   纯逻辑、零 DB、零网络，node 直接跑得动（scripts/test-calendar-moments.mjs、scripts/preview-moments.mjs）。
//
//   🔑 句子全是写好的，不让 AI 现编（和「默认养护日程」同一个做法）：
//      预览里看到的就是用户会收到的；不用每晚给几百只宠物各调一次大模型，也不用再过一遍内容检查。
//      个性化靠「猫 / 狗 × 品种特点 × 年纪」拼句子，品种那句取自 lib/breed-care 的知识库（有出处）。
//
//   🔒 口径：宠物自己开口（「我」）、0 emoji、一件具体的事 + 一个能立刻做的动作；
//      不写诊断、不写药名剂量，涉及身体的一律「问问医生」。不说「今天」（落库那晚和推出去那晚可能差一两天）。
//
//   ⚠️ 节假日表每年年底要补下一年（农历节日）——表里没有的年份，节日提醒自动不发，节气照发。
//      别用系统自带的农历（Intl chinese）现算：新月落在半夜前后的年份它会差一天（实测 2027 春节它算成 2 月 7 日，
//      官方是 2 月 6 日；2030 它算成 2 月 2 日，官方是 2 月 3 日）。

import { breedTraits, breedCare, stageOf } from './breed-care.js';
import { ageInDays } from './reminders.js';
import { speciesGroup } from './routine-care.js';

// ── 日期小工具（全部按北京日期的 'YYYY-MM-DD' 字符串算，和容器时区无关）────────────────
const DAY = 86400000;
function ymdToMs(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
}
function msToYmd(ms) { return new Date(ms).toISOString().slice(0, 10); }
export function addDays(ymd, n) { return msToYmd(ymdToMs(ymd) + n * DAY); }
export function daysBetween(fromYmd, toYmd) { return Math.round((ymdToMs(toYmd) - ymdToMs(fromYmd)) / DAY); }

// ── 节气：太阳视黄经每走 15° 一个（Meeus《天文算法》第 25 章低精度公式）────────────────
//   对照已知的分至时刻，误差在 12 分钟以内——只有节气正好落在北京半夜前后 12 分钟里才可能差一天。
//   句子都写成「立秋了」这种，不说「今天」，差一天也不会说错话。
//   ✅ 2026 冬至＝12 月 22 日（北京 04:48）；交接里写的「12-21」是按 UTC 看的，不对。
const TERM_NAMES = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
  '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];
const TERM_KEYS = ['xiaohan', 'dahan', 'lichun', 'yushui', 'jingzhe', 'chunfen', 'qingming', 'guyu', 'lixia', 'xiaoman',
  'mangzhong', 'xiazhi', 'xiaoshu', 'dashu', 'liqiu', 'chushu', 'bailu', 'qiufen', 'hanlu', 'shuangjiang', 'lidong',
  'xiaoxue', 'daxue', 'dongzhi'];
const D2R = Math.PI / 180;
function sunLongitude(jde) {
  const T = (jde - 2451545.0) / 36525;
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = (357.52911 + 35999.05029 * T - 0.0001537 * T * T) * D2R;
  const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M)
    + (0.019993 - 0.000101 * T) * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  const omega = (125.04 - 1934.136 * T) * D2R;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega);
  return ((lambda % 360) + 360) % 360;
}
const DELTA_T = 69.2 / 86400;   // 力学时比世界时快约 69 秒（2020 年代）
const _termCache = {};
// 某一年的 24 个节气：[{ key, name, at(毫秒), date(北京日期), nearMidnight(离北京半夜不到 15 分钟) }]，按日期排好。
export function solarTerms(year) {
  if (_termCache[year]) return _termCache[year];
  const out = [];
  for (let i = 0; i < 24; i++) {
    const target = (285 + i * 15) % 360;             // 小寒 285°，之后每个 +15°
    let jde = (Date.UTC(year, 0, 6) + i * 15.2184 * DAY) / DAY + 2440587.5 + DELTA_T;
    for (let k = 0; k < 50; k++) {
      const d = ((target - sunLongitude(jde) + 540) % 360) - 180;
      jde += d / 360 * 365.2422;
      if (Math.abs(d) < 1e-7) break;
    }
    const at = (jde - DELTA_T - 2440587.5) * DAY;
    const bj = at + 8 * 3600000;
    const minuteOfDay = ((bj % DAY) + DAY) % DAY / 60000;
    out.push({ key: TERM_KEYS[i], name: TERM_NAMES[i], at, date: msToYmd(bj), nearMidnight: minuteOfDay < 15 || minuteOfDay > 1425 });
  }
  _termCache[year] = out;
  return out;
}

// ── 农历节日（官方日期，每年年底补下一年；scripts/test-calendar-moments.mjs 会拿系统农历对一遍，差一天以上就报）──
const LUNAR_DAYS = {
  2026: { chunjie: '2026-02-17', duanwu: '2026-06-19', zhongqiu: '2026-09-25' },
  2027: { chunjie: '2027-02-06', duanwu: '2027-06-09', zhongqiu: '2027-09-15' },
  2028: { chunjie: '2028-01-26', duanwu: '2028-05-28', zhongqiu: '2028-10-03' },
};
export const LUNAR_YEARS = Object.keys(LUNAR_DAYS).map(Number);

// ── 每个日子说什么 ─────────────────────────────────────────────────────────────
//   window＝相对「那一天」从第几天到第几天之间都可以说（一晚没发出去，第二晚还能补）；
//   weight＝两个日子挨得太近（4 天以内）时留分量大的（见 globalMoments）；
//   temp＝'hot' / 'cold' 时按品种和年纪多补一句；page＝'boarding' 的点开直接到做照护卡那页（要出门的节日）；
//   only＝只对猫 / 只对狗（春分那条只说给猫）。
//   line 是手机通知上那一句（≤20 字，微信硬上限），body 是点进小程序看到的那段。
const TERM_MOMENTS = {
  lichun: {
    weight: 55, window: [0, 3],
    title: '立春了',
    line: { dog: '立春了，换毛季要来，多帮我梳梳', cat: '立春了，换毛季要来，多帮我梳梳' },
    body: {
      dog: '立春了，天慢慢回暖，我的冬毛要开始掉了。这阵子多帮我梳一梳，家里地上的毛也能少一点。',
      cat: '立春了，天慢慢回暖，我身上的厚毛要开始换了。这阵子多帮我梳一梳，我自己舔进肚子里的毛会少很多。',
    },
  },
  jingzhe: {
    weight: 50, window: [0, 3],
    title: '惊蛰了',
    line: { dog: '惊蛰虫醒了，我的驱虫该排上了', cat: '惊蛰虫醒了，我的驱虫该排上了' },
    body: {
      dog: '惊蛰到了，虫子都醒了。草丛里的跳蚤、蜱虫会多起来，我的体内外驱虫可以排上日子了，怎么驱、隔多久驱，问问医生最稳。',
      cat: '惊蛰到了，虫子都醒了。就算我不出门，跳蚤也会跟着鞋子和衣服进家门，我的驱虫可以排上日子了，怎么驱、隔多久驱，问问医生最稳。',
    },
  },
  chunfen: {
    weight: 50, window: [0, 3], only: 'cat',
    title: '春分了',
    line: { cat: '春天到了，门窗纱窗帮我关好' },
    body: { cat: '春分了，外面的猫开始谈恋爱，我也可能跟着躁动、想往外跑。门窗和纱窗帮我关好，开窗通风的时候看着我一点。' },
  },
  lixia: {
    weight: 55, window: [0, 3], temp: 'hot',
    title: '立夏了',
    line: { dog: '立夏了，我的水碗要勤换勤加', cat: '立夏了，我的水碗要勤换勤加' },
    body: {
      dog: '立夏了，天一天天热起来。我的水碗勤换勤加，出门遛弯挪到早晚凉快的时候。',
      cat: '立夏了，天一天天热起来。家里多放一碗水，给我留个通风、阴凉的地方趴着。',
    },
  },
  xiazhi: {
    weight: 55, window: [0, 3], temp: 'hot',
    title: '夏至了',
    line: { dog: '夏至了，中午的地面会烫我的脚', cat: '夏至了，别把我关在闷热屋里' },
    body: {
      dog: '夏至了，接下来是最热的一段。中午的路面能烫伤我的脚垫，遛弯挪到清晨或傍晚，出门前先用手背摸一摸地面。',
      cat: '夏至了，接下来是最热的一段。出门的时候别把我关在不通风的房间里，多放一碗水；要是看到我张着嘴喘气，赶紧帮我降温。',
    },
  },
  dashu: {
    weight: 50, window: [0, 3], temp: 'hot',
    title: '大暑了',
    line: { dog: '大暑最热，车里千万别留我一个', cat: '大暑最热，给我留个凉快的窝' },
    body: {
      dog: '大暑到了，一年里最热的几天。车里哪怕开着窗，也别把我单独留下；我要是喘个不停、站不稳，先帮我降温，再带我去看医生。',
      cat: '大暑到了，一年里最热的几天。家里帮我留个凉快的角落，水碗多放一个；我要是张着嘴喘气、趴着不动，先帮我降温，再带我去看医生。',
    },
  },
  liqiu: {
    weight: 55, window: [0, 3],
    title: '立秋了',
    line: { dog: '立秋了，早晚凉，别让我对着风睡', cat: '立秋了，早晚凉，别让我对着风睡' },
    body: {
      dog: '立秋了，白天还热，早晚开始凉。我睡觉的地方别对着空调和风口，肚子最怕着凉。',
      cat: '立秋了，白天还热，早晚开始凉。我睡觉的地方别对着空调和风口，肚子最怕着凉。',
    },
  },
  bailu: {
    weight: 50, window: [0, 3], temp: 'cold',
    title: '白露了',
    line: { dog: '白露了，夜里凉，窝里帮我加块垫子', cat: '白露了，夜里凉，窝里帮我加块垫子' },
    body: {
      dog: '白露了，白天和夜里温差越来越大。晚上帮我在窝里加块垫子，开着窗睡的话，别让风直吹着我。',
      cat: '白露了，白天和夜里温差越来越大。晚上帮我在窝里加块垫子，开着窗睡的话，别让风直吹着我。',
    },
  },
  qiufen: {
    weight: 50, window: [0, 3],
    title: '秋分了',
    line: { dog: '秋分了，我在换毛，多帮我梳梳', cat: '秋分了，我在换毛，多帮我梳梳' },
    body: {
      dog: '秋分了，天气干起来，我也在换毛。多帮我梳一梳，水碗记得添满。天凉了我胃口会变好，饭量别一下子加太多。',
      cat: '秋分了，天气干起来，我也在换毛。多帮我梳一梳，家里多放一碗水——天干的时候我更不爱喝水。',
    },
  },
  hanlu: {
    weight: 50, window: [0, 3], temp: 'cold',
    title: '寒露了',
    line: { dog: '寒露了，帮我把窝挪到暖和的地方', cat: '寒露了，帮我把窝挪到暖和的地方' },
    body: {
      dog: '寒露了，早晚真的凉了。帮我把窝挪到不透风、暖和一点的地方，出门回来擦干我的爪子和肚子。',
      cat: '寒露了，早晚真的凉了。帮我把窝挪到不透风、暖和一点的地方，别让我睡在窗边吹冷风。',
    },
  },
  shuangjiang: {
    weight: 50, window: [0, 3], temp: 'cold',
    title: '霜降了',
    line: { dog: '霜降了，我睡的地方要垫厚一点', cat: '霜降了，我睡的地方要垫厚一点' },
    body: {
      dog: '霜降了，冷空气一阵一阵地来。我睡的地方垫厚一点，别让我直接趴在冰凉的地砖上。',
      cat: '霜降了，冷空气一阵一阵地来。我睡的地方垫厚一点，别让我直接趴在冰凉的地砖上。',
    },
  },
  lidong: {
    weight: 55, window: [0, 3], temp: 'cold',
    title: '立冬了',
    line: { dog: '立冬了，取暖器边上帮我围一围', cat: '立冬了，取暖器边上帮我围一围' },
    body: {
      dog: '立冬了。开取暖器的时候帮我围一圈，别让我贴得太近烫着毛；屋里一开暖气就干，水碗记得添满。',
      cat: '立冬了。开取暖器的时候帮我围一圈，我最爱贴着它睡，贴太近会烫着毛；屋里一开暖气就干，水碗记得添满。',
    },
  },
  dongzhi: {
    weight: 55, window: [0, 3], temp: 'cold',
    title: '冬至了',
    line: { dog: '冬至吃饺子，葱蒜馅的别喂我', cat: '冬至吃饺子，葱蒜馅的别喂我' },
    body: {
      dog: '冬至到了，一年里夜最长的一天。饺子馅里的葱、蒜、韭菜对我们狗狗不安全，再馋也别喂我；天冷，出门给我穿件衣服。',
      cat: '冬至到了，一年里夜最长的一天。饺子馅里的葱、蒜、韭菜对我们猫咪不安全，再馋也别喂我；天冷，窝里帮我加条毯子。',
    },
  },
  dahan: {
    weight: 50, window: [0, 3], temp: 'cold',
    title: '大寒了',
    line: { dog: '大寒最冷，在家陪我玩一会儿吧', cat: '大寒最冷，在家陪我玩一会儿吧' },
    body: {
      dog: '大寒到了，一年里最冷的时候。出门时间短一点、次数多一点，在家陪我玩玩拔河、找零食，也能把力气用掉。',
      cat: '大寒到了，一年里最冷的时候。我会一直窝着不爱动，每天陪我玩十分钟逗猫棒吧，别让我一个冬天胖一圈。',
    },
  },
};
// 没列进来的节气（雨水、谷雨、小满、芒种、小暑、处暑、小雪、大雪、小寒）＝和养宠关系不大，或者跟前后一个说的是同一件事。
//   清明按节假日说（它既是节气也是假期，要出门的人更需要那句）。

// 节假日：day＝那一天怎么定（农历节日查上面的表，清明跟着节气走，其余是固定日子）。
const HOLIDAY_MOMENTS = {
  yuandan: {
    // 元旦算在前一年里：它的窗口在 12 月底，要和那一年的冬至比谁撞谁
    weight: 65, window: [-2, 0], dayOf: (y) => `${y + 1}-01-01`,
    title: '要跨年啦',
    line: { dog: '跨年放烟花，门窗帮我关好', cat: '跨年放烟花，门窗帮我关好' },
    body: {
      dog: '要跨年啦。外面放烟花的时候我可能会吓得发抖、到处躲，门窗关好，给我留个能钻进去的角落，出门遛弯记得牵紧绳子。',
      cat: '要跨年啦。外面放烟花的时候我可能会吓得躲起来，门窗关好，给我留个能钻进去的角落，别硬把我拉出来。',
    },
  },
  chunjie: {
    weight: 100, window: [-4, -2], dayOf: (y) => LUNAR_DAYS[y] && LUNAR_DAYS[y].chunjie,
    title: '快过年啦',
    line: { dog: '快过年啦，鞭炮和年夜饭帮我防着点', cat: '快过年啦，鞭炮和年夜饭帮我防着点' },
    body: {
      dog: '快过年啦。放鞭炮的时候我会很害怕，门窗关好，遛弯牵紧绳子；年夜饭里的骨头、巧克力、葡萄干别分给我。要出门走亲戚的话，照护卡先帮我写好。',
      cat: '快过年啦。放鞭炮的时候我会很害怕，门窗关好，给我留个能躲的角落；年夜饭里的骨头、葱蒜、巧克力别分给我。要出门走亲戚的话，照护卡先帮我写好。',
    },
  },
  qingming: {
    weight: 60, window: [-3, -1], dayOf: (y) => { const t = solarTerms(y).find((x) => x.key === 'qingming'); return t && t.date; },
    title: '清明要出门吗',
    line: { dog: '清明去踏青，回来帮我查查蜱虫', cat: '清明出门的话，我的水和粮备足' },
    body: {
      dog: '清明要去踏青吗？带上我的话，回来帮我翻翻毛，耳朵后面、脚趾缝里最容易藏蜱虫；草丛里的东西别让我乱吃。',
      cat: '清明要出门的话，我的水和粮帮我备足，猫砂提前清干净。出门超过一天，最好请人来看看我。',
    },
  },
  laodong: {
    weight: 80, window: [-4, -1], dayOf: (y) => `${y}-05-01`, page: 'boarding',
    title: '五一要出门吗',
    line: { dog: '五一出门吗？我的照护卡先写好', cat: '五一出门吗？我的照护卡先写好' },
    body: {
      dog: '五一要出门吗？不带我的话，提前把照护卡写好发给帮忙照看的人：吃什么、怕什么、有事找谁，一张卡就说清楚。带我出门的话，疫苗本和牵引绳别忘了。',
      cat: '五一要出门吗？别只给我留一大盆粮和水就走，最好请人每天来看看我、清清猫砂。照护卡提前写好发给他：吃什么、怕什么、有事找谁，一张卡就说清楚。',
    },
  },
  duanwu: {
    weight: 70, window: [-3, 0], dayOf: (y) => LUNAR_DAYS[y] && LUNAR_DAYS[y].duanwu,
    title: '端午到了',
    line: { dog: '端午的粽子太黏，别分给我吃', cat: '端午的粽子太黏，别分给我吃' },
    body: {
      dog: '端午到了。粽子的糯米又黏又难消化，枣和肉馅也不适合我，再馋也别分给我；雄黄酒更是一口都碰不得。',
      cat: '端午到了。粽子的糯米又黏又难消化，枣和肉馅也不适合我，再馋也别分给我；雄黄酒更是一口都碰不得。',
    },
  },
  zhongqiu: {
    weight: 75, window: [-3, 0], dayOf: (y) => LUNAR_DAYS[y] && LUNAR_DAYS[y].zhongqiu,
    title: '中秋到了',
    line: { dog: '月饼又甜又油，别分给我吃', cat: '月饼又甜又油，别分给我吃' },
    body: {
      dog: '中秋到了。月饼又甜又油，里面的葡萄干、坚果对我不安全，再馋也别分给我；赏月的时候陪我坐一会儿就够啦。',
      cat: '中秋到了。月饼又甜又油，里面的葡萄干、坚果对我不安全，再馋也别分给我；赏月的时候陪我坐一会儿就够啦。',
    },
  },
  guoqing: {
    weight: 90, window: [-5, -1], dayOf: (y) => `${y}-10-01`, page: 'boarding',
    title: '国庆要出门吗',
    line: { dog: '国庆出远门？我的照护卡先写好', cat: '国庆出远门？我的照护卡先写好' },
    body: {
      dog: '国庆长假要出远门吗？不带我的话，提前把照护卡写好发给帮忙照看的人：吃什么、怕什么、有事找谁，一张卡就说清楚。带我出门的话，疫苗本、牵引绳和我吃惯的粮别忘了。',
      cat: '国庆长假要出远门吗？别只给我留一大盆粮和水就走，最好请人每天来看看我、清清猫砂。照护卡提前写好发给他：吃什么、怕什么、有事找谁，一张卡就说清楚。',
    },
  },
};
// 中秋和国庆离得近（8 天以内，2026、2028 都是）＝合成一条「双节」，在两个里先到的那个窗口说。
const SHUANGJIE = {
  weight: 95, page: 'boarding',
  title: '中秋国庆要出门吗',
  line: { dog: '中秋国庆要出门？我的照护卡先写好', cat: '中秋国庆要出门？我的照护卡先写好' },
  body: {
    dog: '中秋国庆连着来。月饼又甜又油，里面的葡萄干、坚果对我不安全，再馋也别分给我。长假要出远门、不带我的话，提前把照护卡写好发给帮忙照看的人：吃什么、怕什么、有事找谁，一张卡就说清楚。',
    cat: '中秋国庆连着来。月饼又甜又油，里面的葡萄干、坚果对我不安全，再馋也别分给我。长假要出远门的话，别只给我留一大盆粮和水就走，最好请人每天来看看我；照护卡提前写好发给他，一张卡就说清楚。',
  },
};
export const MOMENT_TEXTS = { ...TERM_MOMENTS, ...HOLIDAY_MOMENTS, shuangjie: SHUANGJIE };

// ── 一年里「值得开口的日子」（不分宠物）：节气 + 节假日，挨得太近的只留分量大的 ─────────
//   两个日子开始说的那天相差 4 天以上，两条都发得出去；挨得更近（中秋国庆第二天就是秋分）
//   第二条只能在三天后补、话也差不多，就只留更要紧的那个。
//   （09-22 上午按「一周一条」时这里是 7 天——那时怕秋分先占了名额、国庆那条反而发不出去。）
//   返回 [{ key, name, day, from, to, weight, kind:'term'|'holiday', dropped?:[{key,name,why}] }]，按 from 排好。
const MIN_GAP_DAYS = 4;
const _globalCache = {};
export function globalMoments(year) {
  if (_globalCache[year]) return _globalCache[year];
  const cand = [];
  for (const t of solarTerms(year)) {
    const m = TERM_MOMENTS[t.key];
    if (!m) continue;
    cand.push({ key: t.key, name: t.name, day: t.date, kind: 'term', weight: m.weight,
      from: addDays(t.date, m.window[0]), to: addDays(t.date, m.window[1]) });
  }
  const hol = {};
  for (const [key, m] of Object.entries(HOLIDAY_MOMENTS)) {
    const day = m.dayOf(year);
    if (!day) continue;                       // 这一年的农历表还没补 → 这个节日今年不说
    const name = { yuandan: '元旦', chunjie: '春节', qingming: '清明', laodong: '劳动节', duanwu: '端午', zhongqiu: '中秋', guoqing: '国庆' }[key];
    hol[key] = { key, name, day, kind: 'holiday', weight: m.weight, from: addDays(day, m.window[0]), to: addDays(day, m.window[1]) };
  }
  if (hol.zhongqiu && hol.guoqing && Math.abs(daysBetween(hol.zhongqiu.day, hol.guoqing.day)) <= 8) {
    const first = hol.zhongqiu.from <= hol.guoqing.from ? hol.zhongqiu : hol.guoqing;
    cand.push({ key: 'shuangjie', name: '中秋国庆', day: hol.zhongqiu.day, kind: 'holiday', weight: SHUANGJIE.weight,
      from: first.from, to: first.to, merged: ['zhongqiu', 'guoqing'] });
    delete hol.zhongqiu; delete hol.guoqing;
  }
  cand.push(...Object.values(hol));
  // 分量大的先占位；和已占位的任何一个「开始说的那天」相差不到 4 天 → 让掉（记下让给了谁）
  const kept = [];
  const dropped = [];
  for (const c of cand.slice().sort((a, b) => b.weight - a.weight || (a.from < b.from ? -1 : 1))) {
    const clash = kept.find((k) => Math.abs(daysBetween(k.from, c.from)) < MIN_GAP_DAYS);
    if (clash) { dropped.push({ key: c.key, name: c.name, day: c.day, why: `和「${clash.name}」挨得太近，留「${clash.name}」` }); continue; }
    kept.push(c);
  }
  kept.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const out = kept.map((k) => Object.assign({}, k));
  out.dropped = dropped;
  _globalCache[year] = out;
  return out;
}

// 某一天在窗口里的那些日子（跨年的窗口：元旦的窗口在前一年 12 月底，所以前一年也要看）。
export function globalMomentsOn(todayYmd) {
  const y = +String(todayYmd).slice(0, 4);
  const out = [];
  for (const yy of [y - 1, y]) {
    for (const g of globalMoments(yy)) if (g.from <= todayYmd && todayYmd <= g.to) out.push(g);
  }
  return out;
}

// ── 生日：profile.birthday（'YYYY-MM-DD'）那一天起 4 天里都可以说；2 月 29 日生的，平年按 2 月 28 日过 ─────
function birthdayOf(pet, year) {
  const p = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(p.birthday || ''));
  if (!m) return null;
  const born = +m[1];
  const age = year - born;
  if (age < 1 || age > 30) return null;          // 今年刚出生的不算「过生日」；离谱的年份不信
  let mmdd = `${m[2]}-${m[3]}`;
  if (mmdd === '02-29' && !(year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))) mmdd = '02-28';
  const day = `${year}-${mmdd}`;
  if (!Number.isFinite(ymdToMs(day))) return null;
  return { key: 'birthday', name: '生日', day, age, kind: 'birthday', weight: 1000, from: day, to: addDays(day, 3) };
}

// ── 组一条：这只宠物 × 这个日子 → 要发的那一条 ────────────────────────────────────
function speciesOk(m, group) { return !m.only || m.only === group; }
function clip(s) { return String(s || '').replace(/[。；，\s]+$/, ''); }

function extraLines(pet, temp, group, todayYmd) {
  const out = [];
  if (!temp) return out;
  const care = breedCare(pet.species, pet.breed);
  const traits = breedTraits(pet.breed, pet.species);
  const tip = Array.isArray(traits[temp]) && traits[temp][0];
  if (care && tip) out.push(`像我这样的${care.key}，${clip(tip)}。`);
  // 年纪那句：幼年 / 老年各一句（年龄不明就不说，绝不猜）
  const days = ageInDays(pet, todayYmd);
  const stage = days == null ? null : stageOf(days, care && care.size, care ? care.species : group);
  const kid = group === 'cat' ? '大猫咪' : '大狗狗';
  if (stage === 'puppy') out.push(temp === 'hot' ? `我还小，比${kid}更怕热。` : `我还小，比${kid}更怕冷。`);
  if (stage === 'senior') out.push(temp === 'hot' ? '我年纪大了，比年轻的时候更怕热，出门别走太久。' : '我年纪大了，受了凉关节会发僵，窝里帮我垫厚一点。');
  return out;
}

export function buildMoment(pet, occ, todayYmd) {
  const group = speciesGroup(pet && pet.species);
  if (!group || !occ) return null;
  const petId = String((pet && pet.id) || '');
  const home = `pages/pet/pet?petId=${encodeURIComponent(petId)}`;
  if (occ.kind === 'birthday') {
    const age = occ.age;
    const care = breedCare(pet.species, pet.breed);
    const days = ageInDays(pet, todayYmd);
    const senior = days != null && stageOf(days, care && care.size, care ? care.species : group) === 'senior';
    const tips = [
      `我的生日到啦，我 ${age} 岁啦，谢谢你一直陪着我。`,
      '想给我过生日的话，人吃的蛋糕和奶油我吃不了，多陪我玩一会儿、多摸摸我，就是最好的礼物。',
    ];
    if (senior) tips.push('我年纪慢慢大了，一年一次的体检别忘了帮我约上。');
    return {
      type: 'moment', occasion: 'birthday', occasionName: '生日', day: occ.day,
      dedupeKey: `moment:birthday:${occ.day}`,
      title: `我 ${age} 岁啦`, line: `我${age}岁啦，谢谢你一直陪着我`,
      body: tips.join(''), tips, page: home, petId, petName: pet.name || '',
    };
  }
  const m = MOMENT_TEXTS[occ.key];
  if (!m || !speciesOk(m, group) || !m.line[group] || !m.body[group]) return null;
  const tips = [m.body[group], ...extraLines(pet, m.temp, group, todayYmd)];
  const page = m.page === 'boarding'
    ? `pkg-shop/boarding/boarding?petId=${encodeURIComponent(petId)}`
    : home;
  return {
    type: 'moment', occasion: occ.key, occasionName: occ.name, day: occ.day,
    dedupeKey: `moment:${occ.key}:${occ.day}`,
    title: m.title, line: m.line[group], body: tips.join(''), tips, page, petId, petName: pet.name || '',
  };
}

// ── 一家人今天的候选（给 api/cron 用）───────────────────────────────────────────
//   pets＝这个主人名下、能收推送的宠物（调用方已按「最近更新在前」排好）。
//   返回 { list, hold }：
//     list＝今天可以说的，按分量排好 [{ pet, occ, item }]——生日最先，其次节日，再次节气；
//          同一个节日 / 节气只取排在最前、而且说得上话的那一只（春分那条只说给猫）。
//     hold＝接下来 3 天里有哪只要过生日（今天先不说别的：今天发一条，三天规矩会把生日那条挤到窗口外）。
//          （09-22 上午按「一周一条」时是 6 天；改成一周两条后，只有挨着生日的那两三天会真的挤掉它。）
//   已经说过的（去重键有结论）由调用方从 list 里滤掉——这里不碰库。
const HOLD_DAYS = 3;
export function momentCandidates(pets, todayYmd) {
  const list = [];
  let hold = null;
  const y = +String(todayYmd).slice(0, 4);
  const mine = (Array.isArray(pets) ? pets : []).filter((p) => speciesGroup(p && p.species));
  for (const pet of mine) {
    for (const yy of [y - 1, y]) {
      const b = birthdayOf(pet, yy);
      if (b && b.from <= todayYmd && todayYmd <= b.to) {
        const item = buildMoment(pet, b, todayYmd);
        if (item) list.push({ pet, occ: b, item });
      }
    }
    // 接下来 3 天里要过生日（年底看明年 1 月初那个）
    for (const yy of [y, y + 1]) {
      const next = birthdayOf(pet, yy);
      const gap = next ? daysBetween(todayYmd, next.from) : null;
      if (gap != null && gap >= 1 && gap <= HOLD_DAYS && !hold) hold = { pet, occ: next };
    }
  }
  for (const g of globalMomentsOn(todayYmd).sort((a, b) => b.weight - a.weight)) {
    for (const pet of mine) {
      const item = buildMoment(pet, g, todayYmd);
      if (item) { list.push({ pet, occ: g, item }); break; }
    }
  }
  list.sort((a, b) => b.occ.weight - a.occ.weight);
  return { list, hold };
}

export default { solarTerms, globalMoments, globalMomentsOn, buildMoment, momentCandidates, addDays, daysBetween, MOMENT_TEXTS, LUNAR_YEARS };
