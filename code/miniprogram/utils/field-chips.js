// 字段候选词表 · 唯一事实来源（2026-07-28 抽出）
//   宠物主页「点哪块改哪块」也要用同一批词。**加词、改词、删词只改这个文件**，别再往页面里塞新副本。
//
//   用法（页面侧）：const FC = require('../../utils/field-chips');  然后 FC.BREED_CHIPS / FC.CARE_GROUPS …
//   ⚠️ 这里导出的数组/对象是共享引用，页面里**只读、别就地 push/splice**；要加用户自定义项就 concat 出新数组
//      （boarding 的「＋自定义」就是这么做的）。
//
//   📍 已知的其它副本（本次只搬家、不擅自统一，见文件末尾「差异说明」）：
//      - pages/pet/pet.js `_colorsFor()` 仍有一份毛色表（值与本文件 COLOR_CHIPS 一致，等改那页的窗口换成引用）
//      - pkg-social/assistant/assistant.js `CAT_BREEDS`/`DOG_BREEDS` 是**更短的另一份品种表**（值不同，故意保留）

// ── 物种（六项固定，代码值与 pets.species 列一致）────────────
//   2026-07-29：原来是 pages/pet/pet.js 里的一份常量(打开「TA 是谁」半屏用)，那份半屏瘦身后
//   物种改到 petdata 档案表单编辑，顺手把常量搬进这个唯一事实来源文件。
//   2026-08-21 异宠支持：从 6 项扩到 11 项。依据 EXOTIC_PET_SUPPORT_2026-08-21.md §1——
//   白皮书那几个百分比（水族 17.3% / 爬行 13.5% / 鸟 8.7% / 啮齿 7.6%）**分母是犬猫主人、是多选题**，
//   所以异宠不是新市场，是【现有用户家里的第二只】。这决定了做法：在现有页面里补内容，
//   不新建页面、不建异宠知识库、不给它设增长 KPI。
//   ⚠️ 代码值就是 pets.species 列的值（TEXT 无约束，加值不用迁移库）。**改这里必须同步
//      pages/create/create.js 的 SPECIES / SP_LABEL / detectSpecies 三处**（那是第二份副本，
//      建档页用；两份分叉过一次，见文件末尾差异说明）。
const SPECIES_CHIPS = [
  { sp: 'cat', label: '猫' }, { sp: 'dog', label: '狗' }, { sp: 'rabbit', label: '兔' },
  { sp: 'hamster', label: '仓鼠' }, { sp: 'guineapig', label: '豚鼠' }, { sp: 'chinchilla', label: '龙猫' },
  { sp: 'bird', label: '鸟' }, { sp: 'turtle', label: '龟' }, { sp: 'reptile', label: '蜥蜴 / 蛇' },
  { sp: 'fish', label: '鱼' }, { sp: 'other', label: '还没有你家的' },
];
// 物种分组（下面所有"这条对谁显示"都引用这几组，别在各处手抄物种数组）。
//   'other' 的口径：老用户里 'other' 存的是自由文本物种（龙猫/蜥蜴/鹦鹉都可能），认不准，
//   所以它只吃**通用且无医疗风险**的那几条，疫苗一律不给它。
const SP_CATDOG = ['cat', 'dog'];
const SP_SMALL_MAMMAL = ['rabbit', 'hamster', 'guineapig', 'chinchilla'];          // 兔 / 仓鼠 / 豚鼠 / 龙猫
const SP_MAMMAL = SP_CATDOG.concat(SP_SMALL_MAMMAL);
const SP_HERP = ['turtle', 'reptile'];                                            // 龟 / 蜥蜴 / 蛇
const SP_EXOTIC = SP_SMALL_MAMMAL.concat(['bird'], SP_HERP, ['fish']);
const SP_ALL = SP_CATDOG.concat(SP_EXOTIC, ['other']);
// 「不显示」比「编一张」正确：这两组物种整段隐藏疫苗 / 驱虫。
//   依据 §2.4：国内宠物兔无统一疫苗规范，一条「该打疫苗了」对兔子就是错误医嘱；
//   伊维菌素杀龟、口服阿莫西林杀兔——猫狗的驱虫口径套过去会死宠物。
const SPECIES_NO_VACCINE = SP_SMALL_MAMMAL.concat(['bird'], SP_HERP, ['fish'], ['other']);
const SPECIES_NO_DEWORM = ['bird'].concat(SP_HERP, ['fish']);   // 小宠留驱虫（球虫有意义），爬宠/鸟/鱼整段隐藏
function hasVaccine(species) { return SPECIES_NO_VACCINE.indexOf(String(species || '').trim()) < 0; }
function hasDeworm(species) { return SPECIES_NO_DEWORM.indexOf(String(species || '').trim()) < 0; }
// 合规提示（§1.5）：只陈述"要准备什么"，**绝不替用户下法律结论、不写"你可能违法"**——
//   与医疗上「只记现象不下诊断」是同一个原则。
const SPECIES_LEGAL_TIP = {
  bird: '养虎皮、玄凤、牡丹以外的鹦鹉，通常需要有标识卡，编号可以记在这里',
  turtle: '留好来源证明，换城市或就医时用得上',
};

// ── 品种（按物种）──────────────────────────────────────
//   物种认不出（兔/鸟/仓鼠/other）不给品种 chips，只留输入框——这是 petdata 的既有口径（取不到就 []）。
//   AI 照片识别结果（建宠时落 pets.breed）会预填。
// 🔴 2026-08-13：这里原本是手写的 10 个/物种，而后端知识库支持 36 个——用户点不到的那 16 种
//   只能靠自由输入去撞。现在统一从 utils/breed-list.js 取（那份由知识库自动生成，永远同步）。
const breedList = require('./breed-list.js');
// 异宠品种：**手写在这里，不进 breed-list.js**——那份是从 lib/breed-care/_source/breeds.json
//   自动生成的（后端犬猫知识库），异宠没有也不该有对应知识库条目（§六 刻意不做：不建异宠知识库），
//   写进去会被下次生成脚本抹掉。
//      「竟然没有奶牛猫这个品种的选项，调研都不做吗」「没有泰迪犬 垃圾」）。所以每个物种都要给 chips，
//      而且**每个物种的输入框都保留**（petdata 的 suggest 类型本来就是 chips + 自由输入）。
//   🔒 鹦鹉只列三种：国内目前只有虎皮 / 玄凤 / 牡丹（桃脸）可无证合法家养，其余按国家重点保护
//      管理。列出更多等于暗示"随便养"，这一条是刻意的克制，别"补全"。
const EXOTIC_BREEDS = {
  rabbit: ['垂耳兔', '侏儒兔', '獭兔', '狮子兔', '公主兔', '道奇兔', '安哥拉兔', '巨兔'],
  hamster: ['金丝熊（叙利亚）', '三线仓鼠', '一线仓鼠', '布丁仓鼠', '紫仓', '老公公（罗伯罗夫斯基）'],
  guineapig: ['英短豚', '秘鲁豚', '阿比西尼亚豚', '缎毛豚', '无毛豚（斯基尼）'],
  chinchilla: ['标准灰', '银斑', '黑丝绒', '米色', '白色', '紫罗兰'],
  bird: ['虎皮鹦鹉', '玄凤鹦鹉', '牡丹鹦鹉（桃脸）'],
  turtle: ['巴西龟', '草龟（中华草龟）', '花龟', '黄缘闭壳龟', '苏卡达陆龟', '赫曼陆龟', '鳄龟', '麝香龟'],
  reptile: ['豹纹守宫', '睫角守宫', '玉米蛇', '球蟒', '鬃狮蜥', '蓝舌石龙子', '王蛇', '变色龙'],
  fish: ['金鱼', '锦鲤', '孔雀鱼', '斗鱼', '灯科鱼', '鹦鹉鱼', '龙鱼', '观赏虾'],
};
const BREED_CHIPS = Object.assign({ cat: breedList.CAT_BREEDS, dog: breedList.DOG_BREEDS }, EXOTIC_BREEDS);

// ── 疫苗（按物种；物种认不出走 any）──────────────────────
//   ⚠️ 只有猫狗有。其余物种走 hasVaccine() 整段隐藏，**不给空表**——
//      给空表用户会自己填，而"该打疫苗了"对兔/爬宠/鱼就是错误医嘱（§1.2）。
const VACCINE_CHIPS = {
  cat: ['猫三联', '狂犬疫苗', '猫鼻支疫苗'],
  dog: ['犬四联', '犬六联', '犬八联', '狂犬疫苗'],
  any: ['狂犬疫苗'],
};

// ── 驱虫（不分物种）────────────────────────────────────
const DEWORM_CHIPS = ['体内驱虫', '体外驱虫', '体内外同驱'];
// ⚠️ 驱虫/护理/疫苗的「下次到期日」预估周期，统一在下面 REMINDER_ITEMS 那张总表里（cycleDaysFor）。
//   别在这儿再放第二份数字——2026-08-09 前三种驱虫一律按 1 个月催，体内驱虫比通行做法密两倍。

// ── 毛色（按物种）──────────────────────────────────────
//   每组都含 candidate.js 自动识别会带出的通用色（奶油色/橘色/纯黑/纯白/灰色），保证识别到的颜色能高亮；
//   三花/狸花/奶牛色是猫特有花色，只在 cat 组（狗/兔用这些词是误判）。
//   ⚠️ cat 组这 8 个值与 candidate.js `deriveColorFromText` 的映射目标一一对应，改这组要同步改那边。
const COLOR_CHIPS = {
  cat: ['奶牛色', '三花', '橘色', '狸花', '纯黑', '纯白', '灰色', '奶油色'],
  dog: ['奶油色', '橘色', '纯黑', '纯白', '棕色', '灰色', '黄白', '三色', '黑白'],
  rabbit: ['纯白', '纯黑', '灰色', '棕色', '奶油色', '橘色', '花色'],
  bird: ['翠绿', '天蓝', '黄色', '纯白', '灰色', '花色'],
  hamster: ['奶油色', '纯白', '灰色', '棕色', '三色'],
  guineapig: ['三色', '棕白', '纯白', '纯黑', '奶油色', '花色'],
  chinchilla: ['标准灰', '银色', '纯黑', '米色', '纯白', '紫灰'],
  turtle: ['墨绿', '棕褐', '黄绿', '黑色', '花纹'],
  reptile: ['黄化', '原色', '白化', '奶油色', '棕褐', '翠绿', '花纹'],
  fish: ['红色', '橙色', '金色', '银白', '黑色', '蓝色', '花色'],
  other: ['奶油色', '橘色', '纯黑', '纯白', '灰色', '棕色', '花色'],
};

// ── 性别 / 绝育（三态单选）────────────────────────────
//   ⚠️ 「未知」是落库口径：assistant 页问答里的「不确定」在存之前会先归一成「未知」，别把这里改成「不确定」。
const SEX_CHIPS = ['男生', '女生', '未知'];
const STERILIZED_CHIPS = ['已绝育', '未绝育', '未知'];

// ── 寄养六组（全多选；每组 4–7 个常见预设，用户可另加自定义）──────
//   结构：{ key, label, hint?, presets: [] }。选中的标签 compose 成给寄养人的文字。
const CARE_GROUPS = [
  { key: 'feeding', label: '怎么喂', presets: ['早晚各一顿', '自由采食', '一天三顿', '少食多餐'] },
  { key: 'forbidden', label: '千万别喂', hint: '可多选', presets: ['巧克力', '葡萄 / 提子', '洋葱 / 大蒜', '鸡鸭骨头', '牛奶', '生肉', '人吃的饭菜'] },
  { key: 'toilet', label: '厕所 / 遛弯', presets: ['用猫砂盆', '每天遛 1 次', '遛 2 次', '遛 3 次', '定点如厕'] },
  { key: 'fears', label: '怕什么', hint: '可多选', presets: ['打雷', '鞭炮', '陌生人', '吹风机', '独处', '洗澡', '剪指甲'] },
  { key: 'comfort', label: '怎么安抚', hint: '可多选', presets: ['抱抱', '给零食', '陪玩具', '躲小窝', '轻声说话', '放轻音乐'] },
  { key: 'habit', label: '作息 · 习惯', hint: '可多选', presets: ['进出门别让 TA 冲出去', '认生会躲起来', '固定睡某处', '遛弯不能松绳', '爱叫两声', '认人慢热'] },
];

// ── 「TA 今天不太对劲」症状词表（2026-07-30 新增）────────────────────────────
//   为什么加这一块：养宠人真正会掏出手机记录的时刻，往往不是喂完饭，而是"它今天有点不对劲"。
//   而这些恰恰是去医院时最值钱的信息——医生第一句就问「什么时候开始的、这几天怎么样」，
//   🔴 医疗红线：这里只有【现象】，绝不出现任何病名/推断（没有"肠胃炎""可能是…"）。
//      记录完也绝不给建议，最多一句"看病时可以给医生看"。判断永远留给兽医。
//   排序按真实高频：消化 → 精神 → 皮肤 → 呼吸 → 其它可观察信号。
//   「喝水变多」刻意放进来：饮水量突增是很重要的可观察信号，但它属于"偶发观察"，
//   不该做成每天打卡的饮水计数（猫自己去喝，主人根本数不清次数）。
const SYMPTOM_CHIPS = [
  '吐了', '拉稀', '便秘', '便便带血', '不吃饭',
  '没精神', '躲起来', '一直叫',
  '一直挠', '掉毛', '皮肤红',
  '咳嗽', '流鼻涕',
  '喝水变多', '尿频', '走路怪',
];

// 物种专属症状词（2026-08-21）：上面那 16 个是哺乳动物口径，对爬宠/鸟/鱼基本用不上，
//   而这几类恰恰最需要"早期只能靠观察"的记录。**同样只有现象、没有任何病名与推断。**
//   通用的几条（不吃饭/没精神/躲起来）继续复用上面那份，这里只加各自特有的。
const SPECIES_SYMPTOM_CHIPS = {
  rabbit: ['不吃饭', '粪球变小变少', '完全没有粪便', '肚子胀', '磨牙很响', '流口水', '歪头', '不爱动', '眼睛湿'],
  guineapig: ['不吃饭', '粪便变少', '掉毛', '皮肤结痂', '走路怪', '一直叫', '眼睛湿', '流口水'],
  chinchilla: ['不吃饭', '粪便变少变小', '毛变乱', '眼睛湿', '流口水', '趴着不动', '喘', '掉毛'],
  hamster: ['不吃饭', '尾巴湿', '拉稀', '掉毛', '皮肤结痂', '一直睡不醒', '呼吸有声音', '走路怪'],
  bird: ['不吃饭', '炸毛缩着', '趴在笼底', '呼吸有声音', '尾巴一动一动', '流鼻液', '啄自己的毛', '便便变色', '便便变稀', '吐食'],
  turtle: ['不吃饭', '不爱晒背', '眼睛睁不开', '甲壳发白发软', '皮肤发白起絮', '浮在水上', '歪着游', '呼吸有声音', '流鼻涕'],
  reptile: ['拒食', '吐食', '蜕皮不完整', '趾尖有残皮', '嘴边有泡沫', '张嘴呼吸', '不爱动', '身上有黑点', '腹部发红', '歪脖子'],
  fish: ['不吃食', '浮在水面', '沉底不动', '身上有白点', '鳍破损', '身体发白', '呼吸急促', '蹭缸', '游得歪'],
};
function symptomChipsFor(species) {
  return SPECIES_SYMPTOM_CHIPS[String(species || '').trim()] || SYMPTOM_CHIPS;
}

// ── 便便记录词表（2026-08-09 · 有依据地定，别照感觉改）────────────────────────────────
//   依据一｜性状：Purina 粪便评分是宠物医院在用的 7 分制（2 分＝理想）。这里压成用户真会说的 5 档，
//     **顺序从硬到稀**——扫一眼就知道自己在哪一档，比给 7 个专业分级好用。
//     用词取自中文养宠圈高频说法（「软便」「拉稀」，不是"偏软""水样"）。
//   依据二｜异常：兽医问诊必问"什么颜色、有没有血"，中文兽医科普给的危险信号最直白——
//     黑色/带血丝/番茄酱色要立即就医，黄绿色是肠道蠕动太快，灰白涉及胆道。
//     所以带血排第一且单独标红(bad)，其余按"颜色 → 里面有什么"排。
//   🔴 医疗红线：这里只有【现象词】，没有任何病名/推断/建议。判断永远留给兽医。
const POOP_SHAPES = ['干硬', '成形', '软便', '糊状', '拉稀'];
// 哪几档算"不对劲"——首页那一格判断"连着几天"用的就是它（成形/干硬不算）
const POOP_ABNORMAL_SHAPES = ['软便', '糊状', '拉稀'];
const POOP_FLAGS = [
  { t: '带血', bad: true },   // 兽医口径：立即就医级别的信号，唯一标红的一个
  { t: '发黑' },              // 柏油便＝上消化道出血
  { t: '偏黄' },              // 肠道蠕动太快
  { t: '灰白' },              // 胆道相关
  { t: '粘液' },
  { t: '有虫' },
  { t: '没消化' },
];
// 勾了这些 → 记录页给一句"取样带去医院"的提示（照护常识，不是诊断）
const POOP_SAMPLE_FLAGS = ['带血', '有虫'];
function poopIsAbnormal(rec) {
  if (!rec || rec.none) return false;
  if (POOP_ABNORMAL_SHAPES.indexOf(String(rec.shape || '')) >= 0) return true;
  return Array.isArray(rec.flags) && rec.flags.length > 0;
}

// ── 体重单位（刀 5 · 2026-08-21）────────────────────────────────────
//   🔴 为什么必须分单位：仓鼠 45 克、守宫 60 克、虎皮鹦鹉 35 克。按「公斤 + 一位小数」存，
//      45 克 = 0.045 kg，落库那步 Math.round(v*100)/100 会把它变成 0.05 kg = 50 克——
//      **精度当场丢掉，而体重恰恰是这几个物种最早、往往也是唯一的健康信号。**
//   存储约定：记录里同时存 value 和 unit。**老记录没有 unit 字段，一律按 'kg' 读**（全部是猫狗）。
const WEIGHT_UNIT = {
  cat: 'kg', dog: 'kg', rabbit: 'kg', other: 'kg',
  hamster: 'g', guineapig: 'g', chinchilla: 'g', bird: 'g', turtle: 'g', reptile: 'g', fish: 'g',
};
function weightUnitFor(species) { return WEIGHT_UNIT[String(species || '').trim()] || 'kg'; }
function weightUnitOf(rec) { const u = rec && rec.unit; return u === 'g' ? 'g' : 'kg'; }
// 画趋势 / 比大小时统一换成克再比，避免同一只宠物混着两种单位的老新记录时曲线跳崖。
function weightGrams(rec) {
  const v = Number((rec || {}).value) || 0;
  return weightUnitOf(rec) === 'g' ? v : v * 1000;
}
// 滚轮起始位置：停在这个物种的常见量级，比停在 0 好选（沿用猫狗停 4.0kg 的既有做法）。
const WEIGHT_DEFAULT = {
  cat: 4, dog: 4, rabbit: 2, other: 4,
  hamster: 45, guineapig: 900, chinchilla: 500, bird: 90, turtle: 200, reptile: 60, fish: 20,
};
function weightDefaultFor(species) {
  const sp = String(species || '').trim();
  return WEIGHT_DEFAULT[sp] != null ? WEIGHT_DEFAULT[sp] : (weightUnitFor(sp) === 'g' ? 100 : 4);
}
// 存之前的取整口径：克按整数（0.5 克没意义、也称不准），公斤保留两位。
function roundWeight(value, unit) {
  const n = Number(value) || 0;
  return unit === 'g' ? Math.round(n) : Math.round(n * 100) / 100;
}

// ── 提醒事项总表（2026-08-09 · 「加个提醒」半屏 + 所有周期预估的唯一词表）─────────────
//   而我们只有"先记一条记录、再顺带填下次时间"，他根本找不到入口**。这张表就是那个入口的内容。
//   它同时也是新养宠人的教学：每项底下那句"约 3 个月"不点进去就看得见。
//
//   字段：
//     name  展示名，也是落库时的记录名（同名视为同一件事，见 petdata.currentDueIds）
//     kind  落进**已有的哪一类记录**：vaccine / deworming / care —— 刻意不新建数据结构，
//           所以这一刀前端做完就能上线，后端一行不用改、不用部署。
//     days  常见周期（天）。0=不预估，让用户自己挑日子。
//           ⚠️ 用天不用月：刷牙/换猫砂是「每周」，换算成月会被四舍五入成 0（=不预估）。
//     group 分组（半屏「看全部」按它分节）
//     icon  assets/icons 下的文件名（无扩展名）
//     only  只对这些物种显示；不写=都显示。狗不该看见换猫砂，猫也不用挤肛门腺。
//
//   🔒 医疗口径：这里的周期是**成年犬猫的通行做法**，只作预填、用户随时可改可清；
//      幼宠首年疫苗是 2-4 周一针，与此不同——那条留给「第一年养护表」，别在这张表里硬套。
const REMINDER_ITEMS = [
  // ── 犬猫（原有 19 条；2026-08-21 补上 only，此前它们对所有物种都显示＝养蛇的人会看到"挤肛门腺"）──
  { name: '狂犬疫苗', kind: 'vaccine', days: 365, group: '健康', icon: 'vaccine', only: SP_CATDOG },
  { name: '传染病疫苗', kind: 'vaccine', days: 365, group: '健康', icon: 'vaccine', only: SP_CATDOG },
  { name: '体内驱虫', kind: 'deworming', days: 90, group: '健康', icon: 'bug', only: SP_MAMMAL.concat(['other']) },
  { name: '体外驱虫', kind: 'deworming', days: 30, group: '健康', icon: 'droplet', only: SP_MAMMAL.concat(['other']) },
  { name: '体内外同驱', kind: 'deworming', days: 30, group: '健康', icon: 'bug', only: SP_CATDOG },
  { name: '体检', kind: 'care', days: 365, group: '健康', icon: 'stethoscope' },
  { name: '抗体检测', kind: 'care', days: 365, group: '健康', icon: 'dna', only: SP_CATDOG },
  { name: '洁牙', kind: 'care', days: 365, group: '健康', icon: 'tooth', only: SP_CATDOG },
  { name: '洗澡', kind: 'care', days: 30, group: '洗护', icon: 'bath', only: SP_CATDOG },
  { name: '剪指甲', kind: 'care', days: 30, group: '洗护', icon: 'scissors', only: SP_CATDOG.concat(['rabbit', 'guineapig', 'chinchilla', 'other']) },
  { name: '刷牙', kind: 'care', days: 7, group: '洗护', icon: 'tooth', only: SP_CATDOG },
  { name: '清耳朵', kind: 'care', days: 30, group: '洗护', icon: 'ear', only: SP_CATDOG.concat(['rabbit']) },
  { name: '梳毛', kind: 'care', days: 7, group: '洗护', icon: 'comb', only: SP_CATDOG.concat(['rabbit', 'guineapig', 'chinchilla', 'other']) },
  { name: '挤肛门腺', kind: 'care', days: 30, group: '洗护', icon: 'paw', only: ['dog'] },
  { name: '换猫砂', kind: 'care', days: 7, group: '家里', icon: 'litter', only: ['cat'] },
  { name: '洗猫砂盆', kind: 'care', days: 30, group: '家里', icon: 'litter', only: ['cat'] },
  { name: '洗食盆水盆', kind: 'care', days: 7, group: '家里', icon: 'bowl', only: SP_MAMMAL.concat(['bird', 'other']) },
  { name: '换滤芯', kind: 'care', days: 30, group: '家里', icon: 'filter', only: SP_CATDOG },
  { name: '消毒清洁', kind: 'care', days: 30, group: '家里', icon: 'spray' },

  // ── 全物种通用（§4 两条投入产出比最高的）────────────────────────────
  //   体重：爬宠配合喂食判断、鸟是核心信号、兔/豚鼠/龙猫/仓鼠每周、龟也称。猫狗本来就有体重块。
  { name: '称体重', kind: 'care', days: 7, group: '健康', icon: 'scale', only: SP_EXOTIC,
    why: '异宠会撑着不表现难受，体重常常是最早、也是唯一的信号' },

  // ── 兔 ──────────────────────────────────────────────────────
  //   ⚠️ 刻意没有疫苗：境外口径是 RHDV-2 首免两针 + 每年加强，但中国疫苗口径未核实，核实前不做。
  { name: '今天吃了没 · 拉了没', kind: 'care', days: 1, group: '健康', icon: 'bowl', only: ['rabbit'],
    why: '超过 4 小时不吃、或粪球明显变少变小，就该看医生了——这是兔子最要命的一条' },
  { name: '提摩西草补货', kind: 'care', days: 7, group: '家里', icon: 'flower', only: ['rabbit'],
    why: '门牙每月长 2-3 毫米，全靠不停吃草磨掉' },
  { name: '牙齿看一眼', kind: 'care', days: 30, group: '健康', icon: 'tooth', only: ['rabbit', 'guineapig', 'chinchilla'],
    why: '门牙和臼齿长歪了会扎到嘴，早看见早处理' },

  // ── 豚鼠 ────────────────────────────────────────────────────
  { name: '维生素 C', kind: 'care', days: 1, group: '健康', icon: 'pill', only: ['guineapig'],
    why: '豚鼠自己合成不了维 C，缺两周就可能出问题——这条是每天的事' },
  { name: '今天吃了没 · 拉了没', kind: 'care', days: 1, group: '健康', icon: 'bowl', only: ['guineapig', 'chinchilla', 'hamster'],
    why: '小家伙不吃不拉，往往是最早能看出来的不对劲' },
  { name: '干草补货', kind: 'care', days: 7, group: '家里', icon: 'flower', only: ['guineapig', 'chinchilla'],
    why: '草要一直有，牙和肠子都靠它' },

  // ── 龙猫 ────────────────────────────────────────────────────
  { name: '沙浴', kind: 'care', days: 2, group: '洗护', icon: 'sparkle', only: ['chinchilla'],
    why: '一周 2-4 次，每次别超过 30 分钟就把沙盆撤走；洗太勤皮肤会干' },
  { name: '室温看一眼', kind: 'care', days: 1, group: '环境', icon: 'flame', only: ['chinchilla'],
    why: '龙猫极怕热，超过 26℃ 就有中暑风险' },
  { name: '磨牙木更换', kind: 'care', days: 30, group: '家里', icon: 'tooth', only: ['chinchilla', 'hamster'],
    why: '牙一直在长，得有东西让 TA 啃' },

  // ── 仓鼠 ────────────────────────────────────────────────────
  { name: '室温看一眼', kind: 'care', days: 1, group: '环境', icon: 'snowflake', only: ['hamster'],
    why: '低于 20℃ 会假冬眠，睡过去就醒不来了；20-28℃ 最稳' },
  { name: '垫料更换', kind: 'care', days: 7, group: '家里', icon: 'litter', only: ['hamster'],
    why: '潮了闷了容易出皮肤和呼吸道毛病' },
  { name: '跑轮检查', kind: 'care', days: 7, group: '家里', icon: 'refresh', only: ['hamster'],
    why: '有缝隙或太小的跑轮会伤到脚和背' },

  // ── 鸟（鹦鹉）────────────────────────────────────────────────
  { name: '早上称体重', kind: 'care', days: 1, group: '健康', icon: 'scale', only: ['bird'],
    why: '固定在早饭前称。鸟会主动藏病，体重下降常常是唯一能提前发现的信号' },
  { name: '看一眼便便', kind: 'care', days: 1, group: '健康', icon: 'poop', only: ['bird'],
    why: '颜色和形状变了，是身体最早说出口的话' },
  { name: '换食换水 · 清笼', kind: 'care', days: 1, group: '家里', icon: 'bowl', only: ['bird'],
    why: '水一天一换，剩食别过夜' },
  { name: '放风时间', kind: 'care', days: 1, group: '洗护', icon: 'compass', only: ['bird'],
    why: '关久了会啄羽、会闷出毛病' },
  { name: '洗澡 · 晒太阳', kind: 'care', days: 2, group: '洗护', icon: 'sun', only: ['bird'],
    why: '晒太阳要开窗或用专用灯，隔着玻璃没用' },
  { name: '磨爪 · 修喙', kind: 'care', days: 30, group: '洗护', icon: 'scissors', only: ['bird'] },
  { name: '换羽期记录', kind: 'care', days: 0, group: '健康', icon: 'refresh', only: ['bird'],
    why: '换羽很耗体力，这段时间掉羽量和吃的东西都值得记一笔' },

  // ── 龟 ──────────────────────────────────────────────────────
  //   ⚠️ 差异化空位：市面上的爬宠工具几乎都围着蛇和蜥蜴设计，龟的这几条在那些工具里基本没有。
  { name: '晒背', kind: 'care', days: 2, group: '健康', icon: 'sun', only: ['turtle'],
    why: '一周至少 3 次、每次 45 分钟以上，晒不够会软甲' },
  { name: '换水', kind: 'care', days: 3, group: '环境', icon: 'droplet', only: ['turtle'],
    why: '没有过滤就 2-3 天一次；自来水提前晒两天再用' },
  { name: '水温看一眼', kind: 'care', days: 7, group: '环境', icon: 'flame', only: ['turtle'],
    why: '低于 25℃ 会停食、变得不爱动' },
  { name: '甲壳 · 皮肤 · 眼睛看一眼', kind: 'care', days: 7, group: '健康', icon: 'clipboard', only: ['turtle'],
    why: '看到发白、脱皮、睁不开眼就记下来，带去给医生看' },
  { name: '冬眠前准备', kind: 'care', days: 365, group: '健康', icon: 'snowflake', only: ['turtle'],
    why: '入冬前要先停食清空肠子，肚子里有东西就冬眠会很危险' },

  // ── 爬宠（蜥蜴 / 蛇 / 守宫）──────────────────────────────────
  { name: 'UVB 灯管更换', kind: 'care', days: 365, group: '环境', icon: 'bulb', only: SP_HERP,
    why: '灯还亮着，但紫外线早就衰减到接近没有了——这件事肉眼绝对看不出来' },
  { name: '喂食日', kind: 'care', days: 7, group: '健康', icon: 'bowl', only: ['reptile'],
    why: '幼体 5-7 天、成体 7-14 天，比猫狗稀疏得多，按 TA 的年龄改' },
  { name: '钙粉 · 维生素', kind: 'care', days: 7, group: '健康', icon: 'pill', only: SP_HERP,
    why: '纯钙大多数餐都撒，含 D3 的和综合维生素每周各一两次' },
  { name: '蜕皮跟进', kind: 'care', days: 0, group: '健康', icon: 'refresh', only: ['reptile'],
    why: '起雾之后重点看趾尖和尾尖有没有残皮，缠住了会坏死' },
  { name: '温湿度抄一次', kind: 'care', days: 7, group: '环境', icon: 'flame', only: SP_HERP,
    why: '记的是实测值，不是控制器上显示的数' },
  { name: '水盆换水刷洗', kind: 'care', days: 2, group: '环境', icon: 'droplet', only: ['reptile'] },
  { name: '垫材更换', kind: 'care', days: 14, group: '家里', icon: 'litter', only: SP_HERP,
    why: '厨房纸 1-2 周，散状垫材 4-6 周' },

  // ── 水族 ────────────────────────────────────────────────────
  //   ⚠️ 水族真正的高危窗口是开缸头 30 天（第 10-25 天鱼会死，氨约第 12 天见顶、
  //      亚硝酸盐约第 25 天见顶）。所以第一条刻意做成"新缸每天看一眼"，而不是一张水质表。
  { name: '新缸每天看一眼', kind: 'care', days: 1, group: '环境', icon: 'home', only: ['fish'],
    why: '开缸头一个月最容易出事：第 10 到 25 天是死鱼高峰，头三天起每两天换 10-15% 的水' },
  { name: '水质检测', kind: 'care', days: 7, group: '环境', icon: 'clipboard', only: ['fish'],
    why: '记温度、pH、氨、亚硝酸盐、硝酸盐；新缸要 2-3 天一次' },
  { name: '换水', kind: 'care', days: 7, group: '环境', icon: 'droplet', only: ['fish'],
    why: '一次别超过两成到一半，换太猛会把刚建立的硝化系统打散' },
  { name: '滤材清洗', kind: 'care', days: 30, group: '家里', icon: 'filter', only: ['fish'],
    why: '用换下来的原缸水冲，别用自来水冲洗' },
  { name: '补蒸发水', kind: 'care', days: 7, group: '环境', icon: 'droplet', only: ['fish'],
    why: '新水要先除氯静置' },
  { name: '喂食', kind: 'care', days: 1, group: '健康', icon: 'bowl', only: ['fish'],
    why: '少量、几分钟吃完最好；喂多了残饵是水质变坏的头号原因' },
  { name: '水草打理', kind: 'care', days: 7, group: '家里', icon: 'scissors', only: ['fish'],
    why: '施肥、二氧化碳、剪草' },
];
const REMINDER_GROUP_ORDER = ['健康', '环境', '洗护', '家里'];
//   猫把「换猫砂」顶进来、不给洗澡（猫一年洗不了几次）；狗反过来。其余物种走 any。
const COMMON_REMINDERS = {
  cat: ['体内驱虫', '体外驱虫', '传染病疫苗', '剪指甲', '换猫砂', '体检'],
  dog: ['体内驱虫', '体外驱虫', '狂犬疫苗', '洗澡', '剪指甲', '体检'],
  // 异宠六件：**第一件一律是那个物种最要命的那条**（依据 §4 每种的 ⭐）。
  rabbit: ['今天吃了没 · 拉了没', '提摩西草补货', '称体重', '剪指甲', '梳毛', '体检'],
  guineapig: ['维生素 C', '今天吃了没 · 拉了没', '干草补货', '称体重', '剪指甲', '体检'],
  chinchilla: ['室温看一眼', '沙浴', '今天吃了没 · 拉了没', '干草补货', '称体重', '体检'],
  hamster: ['室温看一眼', '今天吃了没 · 拉了没', '垫料更换', '称体重', '磨牙木更换', '体检'],
  bird: ['早上称体重', '看一眼便便', '换食换水 · 清笼', '放风时间', '洗澡 · 晒太阳', '体检'],
  turtle: ['晒背', '换水', '水温看一眼', '甲壳 · 皮肤 · 眼睛看一眼', 'UVB 灯管更换', '称体重'],
  reptile: ['喂食日', 'UVB 灯管更换', '温湿度抄一次', '钙粉 · 维生素', '蜕皮跟进', '称体重'],
  fish: ['换水', '水质检测', '喂食', '滤材清洗', '补蒸发水', '新缸每天看一眼'],
  any: ['体检', '消毒清洁', '体内驱虫', '剪指甲', '梳毛', '洗食盆水盆'],
};
// 🔴 查表必须带物种：2026-08-21 补异宠后**名字会撞车**——「换水」龟是 3 天、鱼是 7 天；
//   「室温看一眼」龙猫是怕热、仓鼠是怕冷，两句「为什么」完全相反。按名字取第一条会串物种，
//   养鱼的人拿到龟的周期、养仓鼠的人读到龙猫的解释。所以：**先在该物种能看到的项里找，
//   找不到再全表兜底**（兜底是为了老数据——用户几个月前存的记录名，那时还没有物种过滤）。
function reminderItem(name, species) {
  const n = String(name || '').trim();
  if (!n) return null;
  const sp = String(species || '').trim();
  if (sp) {
    const hit = reminderItemsFor(sp).find((it) => it.name === n);
    if (hit) return hit;
  }
  return REMINDER_ITEMS.find((it) => it.name === n) || null;
}
function reminderItemsFor(species) {
  const sp = String(species || '').trim();
  // 认不出物种（含老用户的 'other'）→ 只给**无 only 的通用项**，疫苗一律不给：
  //   物种不明时推荐疫苗＝可能给兔子推狂犬，那是错误医嘱（§1.2）。
  if (!sp || SP_ALL.indexOf(sp) < 0) return REMINDER_ITEMS.filter((it) => !it.only);
  return REMINDER_ITEMS.filter((it) => !it.only || it.only.indexOf(sp) >= 0);
}
function commonRemindersFor(species) {
  const sp = String(species || '').trim();
  const names = COMMON_REMINDERS[sp] || COMMON_REMINDERS.any;
  const seen = {};
  return names.map((n) => reminderItem(n, sp)).filter((it) => {
    if (!it || seen[it.name]) return false;   // 撞名去重：同屏不该出现两个一样的格子
    seen[it.name] = 1; return true;
  });
}
// 「看全部」那一层：按组分节，空组不返回。
function reminderGroupsFor(species) {
  const list = reminderItemsFor(species);
  return REMINDER_GROUP_ORDER
    .map((g) => ({ group: g, items: list.filter((it) => it.group === g) }))
    .filter((sec) => sec.items.length);
}
//   成年犬猫的联苗是一年一次，但**幼犬幼猫首年是 2-4 周一针、连打三针**——一律按一年估，
//   等于把最需要提醒的那批人（刚接回幼崽的新手）提醒错，而且错得最离谱（该 3 周后打的，
//   我们告诉他明年再来）。所以：≤4 月龄 + 联苗类 → 按 21 天（2-4 周取中间，偏早一点更安全）。
//   ⚠️ 狂犬不套这条：狂犬是 3 月龄打首针、之后就是一年一次，没有"首年多针"。
//   ⚠️ 算不出年龄（没填生日也没年龄）→ 回到 365，绝不瞎猜（宁可估保守，也别催人多打针）。
const PUPPY_MONTHS = 4;
const PUPPY_VACCINE_DAYS = 21;
function isPuppyVaccine(kind, name, ageMonths) {
  if (kind !== 'vaccine') return false;
  const m = Number(ageMonths);
  if (!Number.isFinite(m) || m <= 0 || m >= PUPPY_MONTHS) return false;
  return !/狂犬/.test(String(name || ''));
}
// 「下次到期日」预估周期（天）。0=不预估。所有预估都从这一个口子走，别再各处写死数字。
//   认不出名字时按类型兜底：疫苗一年、驱虫一个月（宁可早提醒一次，也别漏）；护理不猜。
//   ageMonths 可选：只有疫苗用得上（见 isPuppyVaccine），不传＝按成年口径。
//   🔴 2026-08-21 修（刀 3.3）：新增第一优先级 = **记录自己带的 cycle**。
//      在此之前，`care` 类且名字不在词表里 → 一律返回 0 → 下次日期算不出来 →
//      **用户自己写的那条提醒，点完「已经做了」就永远消失了**。
//      那不是"没做自定义"，是自定义做了一半、最后一环断在这里（见 EXOTIC_PET_SUPPORT §2.2）。
//      教训：给"白名单词表"打补丁时，必须同时问一句「不在词表里的那条路现在通不通」。
//   opts（可选，全部选填）：{ species, cycle }
//      species 物种，用来消掉同名项的歧义（「换水」龟 3 天 / 鱼 7 天）
function cycleDaysFor(kind, name, ageMonths, opts) {
  const o = opts || {};
  const own = Number(o.cycle);
  if (Number.isFinite(own) && own > 0) return own;      // ← 用户自己定的周期，压倒一切
  if (isPuppyVaccine(kind, name, ageMonths)) return PUPPY_VACCINE_DAYS;
  const hit = reminderItem(name, o.species);
  if (hit) return hit.days;
  if (kind === 'vaccine') return 365;
  if (kind === 'deworming') return 30;
  return 0;
}
//   days 直接落进记录的 cycle 字段，被上面 cycleDaysFor 第一优先级读走。
//   ⚠️ 这几个数都要能被 nextDueFrom 正确处理：7/14 走按天加，30/90/180/365 走日历同一天。
const CYCLE_CHIPS = [
  { label: '不重复', days: 0 },
  { label: '每周', days: 7 },
  { label: '每两周', days: 14 },
  { label: '每月', days: 30 },
  { label: '每 3 个月', days: 90 },
  { label: '每半年', days: 180 },
  { label: '每年', days: 365 },
];
function cycleChipLabel(days) {
  const d = Number(days) || 0;
  const hit = CYCLE_CHIPS.find((c) => c.days === d);
  return hit ? hit.label : cycleLabel(d);
}
// 从某天 + 周期天数 → 「下次到期日」。半屏和记录表单都调这一个，别各写各的日期算法。
//   🔑 月/年级别的周期走**日历上的同一天**：8月9日 + 90 天记成 11月9日，而不是硬数 90 天落到 11月7日。
//      用户心里记的是"每月 9 号""明年今天"，日期对不上会让人以为算错了。月末溢出（1月31日 + 1 个月）
//      回拨到当月最后一天。周级别（7 天）才真按天加。
function _pad2(n) { return n < 10 ? '0' + n : '' + n; }
function _ymd(d) { return d.getFullYear() + '-' + _pad2(d.getMonth() + 1) + '-' + _pad2(d.getDate()); }
function _parseYMD(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null; }
function _shiftMonths(base, months) {
  const d = new Date(base.getFullYear(), base.getMonth() + months, base.getDate());
  if (d.getDate() !== base.getDate()) d.setDate(0); // 2月30日这种 → 回拨到当月最后一天
  return _ymd(d);
}
function nextDueFrom(dateStr, days) {
  const d = Number(days) || 0;
  if (!d) return '';
  const base = _parseYMD(dateStr) || new Date();
  if (d % 365 === 0) return _shiftMonths(base, 12 * (d / 365));
  if (d % 30 === 0) return _shiftMonths(base, d / 30);
  return _ymd(new Date(base.getFullYear(), base.getMonth(), base.getDate() + d));
}
// 「下次」算到了今天以前（上次那天选得很早）→ 就是今天：已经到日子了（排 bug 4-5 · 2026-10-13）。
//   以前照算：下次落在过去，首页过期 60 天以上的不显示、后台也不推，这件事悄悄没了，
//   存的时候却说「X 月 X 日提醒你」（一个已经过去的日子）。半屏和记录表单自动算的「下次」都走这一个。
//   ⚠️ 只管自动算的；用户自己点的下次日期照他点的存。
function nextDueOrToday(dateStr, days) {
  const n = nextDueFrom(dateStr, days);
  if (!n) return '';
  const t = _ymd(new Date());
  return n < t ? t : n;
}
// 「已经做了 / 已经打了」补一条今天的记录：下次日期怎么算（2026-09-19 · petdata-4）。
//   🔴 首页「接下来」那颗按钮和档案页「要按时做的」那颗按钮必须算出同一个日子——以前档案页那颗
//      既不看原来那条记录自己带的周期（cycleDays），也不带物种：自己写的「给龟洗壳 · 每周」点完
//      下次提醒是空的，这件事从此不再提醒；「洗澡」改成每两周的被改回每月；养鱼的「换水」拿到龟的 3 天。
//   src＝触发它的那条旧记录（可空）。返回 { cycleDays, next }：cycleDays 要跟着新记录一起存下去，
//      不然下一次补记又回到「算不出来」。算不出就 next=''，绝不瞎编一个日子。
//      （不然表单上「多久一次」亮着「不重复」、下面「下次提醒」却有日子，自相矛盾）。
//      ⚠️ 疫苗 / 驱虫不这么做：写死一个周期会压过「幼宠联苗 3 周一针」那条按月龄的规则。
function nextForDone(kind, name, src, species, ageMonths, dateStr) {
  const cycle = Number(src && src.cycleDays) || 0;
  const days = cycleDaysFor(kind, name, ageMonths, { species: species || '', cycle: cycle });
  const hit = (!cycle && kind === 'care') ? reminderItem(name, species) : null;
  return { cycleDays: cycle || ((hit && hit.days) || 0), next: days ? nextDueFrom(dateStr, days) : '' };
}
// 同一件事只认「最新那条」（2026-09-19 · M-DUE-LATEST，原档案页 currentDueIds 挪到这里共用）。
//   同一件事会被记很多次（每年一针狂犬、每月一次驱虫），只有每个名字下**日期最新**的那条代表现在；
//   🔴 「最新」在**全部记录**里挑，包括没设下次日期的——主人自己点「＋添加」补记一条、选了「不重复」，
//      那就是说"做过了、以后不用提醒"，旧那条停在过去的 next 不能再冒出来念叨。
//   日期相同取列表里靠前那条（新记的在前）。名字比较前先去掉首尾空格。
//   返回 { 有效记录的 id: true }。没有 id 的老记录由调用方一律当有效（宁可多提醒一次，不静默漏提醒）。
function latestByName(list) {
  const best = {};
  (Array.isArray(list) ? list : []).forEach((r) => {
    if (!r) return;
    const k = String(r.name || '').trim();
    // 〔2026-10-12 · 首页 F2〕「加个提醒」选「不记得了」存的是只有下次日期、没有上次日期的一条。按日期比它永远输给老记录
    //   （'' 排最前）→ 刚加的提醒被去年那条盖掉、首页还报旧日子。没有 date 的按 next 排：它是今天才排的，next 一定在老记录之后。
    //   点了「做完了 / 不再提醒」这种只有下次日期的那条会整条拿掉（它什么都不剩了），新记的那条接上（pages/petdata onEditorSave / onDueStop、pages/pet 「已经做了」）。
    const key = (x) => String((x && (x.date || x.next)) || '');
    if (!best[k] || key(r).localeCompare(key(best[k])) > 0) best[k] = r;
  });
  const out = {};
  Object.keys(best).forEach((k) => { if (best[k] && best[k].id) out[best[k].id] = true; });
  return out;
}
// 一份记录里「还算数、带下次日期」的那些：首页「接下来」、到期几件、「我的」页红点、档案页到期卡都先过这一道。
function currentDueRecords(list) {
  const cur = latestByName(list);
  return (Array.isArray(list) ? list : []).filter((r) => r && r.next && (!r.id || cur[r.id]));
}
// 周期的人话（"约 3 个月""每周"），半屏和记录页都用同一句，别两处各写各的。
function cycleLabel(days) {
  const d = Number(days) || 0;
  if (!d) return '自己挑日子';
  if (d >= 365) return '一年一次';
  if (d >= 28) return '约 ' + Math.round(d / 30) + ' 个月';
  if (d >= 7) return d === 7 ? '每周' : '约 ' + Math.round(d / 7) + ' 周';
  return d + ' 天一次';
}
// 护理表单的建议 chips（原 CARE_CHIPS）：从总表里取 care 类，两处不再各存一份词表。
// 护理表单的建议 chips：**按物种给**，否则养蛇的人在「做了什么」里会看到"挤肛门腺""换猫砂"。
//   CARE_NAMES 保留为犬猫口径的旧导出（还有别处引用时不至于当场空），新代码一律用 careNamesFor。
function careNamesFor(species) {
  const seen = {};
  return reminderItemsFor(species)
    .filter((it) => it.kind === 'care')
    .map((it) => it.name)
    .filter((n) => (seen[n] ? false : (seen[n] = 1)));
}
const CARE_NAMES = careNamesFor('cat');

// ── 按物种取词表：三个字段的兜底口径不一样，别自己再猜一遍 ──────
function breedChipsFor(species) { return BREED_CHIPS[species] || []; }                      // 认不出物种 → 不给 chips
function vaccineChipsFor(species) { return VACCINE_CHIPS[species] || VACCINE_CHIPS.any; }   // 认不出物种 → 只给狂犬
function colorChipsFor(species) { return COLOR_CHIPS[species] || COLOR_CHIPS.other; }       // 认不出物种 → 通用色
function careGroup(key) { return CARE_GROUPS.find((g) => g.key === key) || null; }
// 寄养六组按物种换 presets（2026-08-21）：原来那份全是猫狗——「每天遛 1 次」「用猫砂盆」
//   「巧克力」，养蛇的人拿去给朋友看，一条都对不上。只换预设词，结构和 key 一个不动。
//   ⚠️ forbidden（千万别喂）这组对异宠尤其要紧，而且**只写"别喂什么"这种零风险的事实**，
//      不写份量、不写该喂什么——那属于养护建议，异宠方向上我们不给（见 §六 刻意不做）。
const SPECIES_CARE_PRESETS = {
  rabbit: {
    feeding: ['干草无限量', '每天一小把粮', '每天一点新鲜蔬菜', '随时有干净水'],
    forbidden: ['巧克力', '洋葱 / 大蒜', '牛奶', '人吃的饭菜', '大量水果', '面包点心'],
    toilet: ['用厕所盆', '每天清一次', '垫料要换', '不用遛'],
    fears: ['大声响', '被抱起来', '陌生人', '狗猫', '独处'],
    comfort: ['轻声说话', '给一片菜叶', '让 TA 躲窝里', '慢慢靠近'],
    habit: ['超过 4 小时不吃要马上说', '粪便变少要马上说', '别让 TA 乱啃电线', '不能水洗'],
  },
  guineapig: {
    feeding: ['干草无限量', '每天补维生素 C', '每天一点新鲜蔬菜', '随时有干净水'],
    forbidden: ['巧克力', '洋葱 / 大蒜', '牛奶', '人吃的饭菜', '兔粮（维C不够）'],
    toilet: ['垫料每天清', '不用遛'],
    fears: ['大声响', '被抱起来', '陌生人', '独处'],
    comfort: ['轻声说话', '给一片菜叶', '让 TA 躲窝里'],
    habit: ['不吃不拉要马上说', '维生素 C 不能断', '不能水洗'],
  },
  chinchilla: {
    feeding: ['干草无限量', '每天一小把粮', '零食要非常少', '随时有干净水'],
    forbidden: ['水果干', '坚果', '巧克力', '人吃的饭菜', '新鲜蔬菜'],
    toilet: ['每天清便盆', '沙浴每周 2-4 次', '不用遛'],
    fears: ['热', '大声响', '被抱起来', '独处'],
    comfort: ['轻声说话', '让 TA 躲窝里', '开空调降温'],
    habit: ['绝对不能水洗', '室温超过 26℃ 要马上说', '沙盆放 30 分钟就撤走'],
  },
  hamster: {
    feeding: ['每天一小勺粮', '一点点蔬菜', '随时有干净水'],
    forbidden: ['巧克力', '洋葱 / 大蒜', '柑橘', '人吃的饭菜', '杏仁'],
    toilet: ['垫料每周换', '厕所砂每天筛', '不用遛'],
    fears: ['吵', '白天被吵醒', '被抓起来', '冷'],
    comfort: ['别吵 TA 睡觉', '给一颗瓜子', '让 TA 自己出来'],
    habit: ['室温低于 20℃ 要马上说（会假冬眠）', '尾巴湿要马上说', 'TA 晚上才活动'],
  },
  bird: {
    feeding: ['每天换新粮', '一点新鲜蔬果', '随时有干净水'],
    forbidden: ['牛油果', '巧克力', '咖啡因', '洋葱 / 大蒜', '人吃的饭菜', '酒'],
    toilet: ['笼底每天清', '不用遛，放风就好'],
    fears: ['突然的动作', '陌生人', '黑暗里被惊到', '吸尘器'],
    comfort: ['轻声说话', '给一小粒零食', '盖上笼布'],
    habit: ['不粘锅加热的气味会要 TA 的命，厨房别开着门', '每天放风一会儿', '炸毛缩着要马上说'],
  },
  turtle: {
    feeding: ['隔天喂一次', '几分钟吃完的量', '水要干净'],
    forbidden: ['人吃的饭菜', '面包', '牛奶', '过量肉'],
    toilet: ['没有过滤就 2-3 天换水', '自来水要晒过再用'],
    fears: ['被翻过来', '突然的震动'],
    comfort: ['让 TA 自己躲', '别频繁上手'],
    habit: ['每天要晒背', '水温低于 25℃ 会不吃', '加热棒别拔'],
  },
  reptile: {
    feeding: ['按纸上写的日子喂', '不到日子不用喂', '水盆随时有水'],
    forbidden: ['野外抓的虫', '人吃的饭菜', '没除过的果蔬'],
    toilet: ['粪便看到就清', '垫材脏了换'],
    fears: ['被频繁上手', '突然的震动', '温度骤变'],
    comfort: ['让 TA 待在躲避屋里', '别打扰'],
    habit: ['UVB 灯和加热别关', '几天不吃是正常的', '正在蜕皮时别碰'],
  },
  fish: {
    feeding: ['每天一次', '几分钟吃完的量', '宁可少喂'],
    forbidden: ['喂太多（残饵会坏水）', '人吃的东西'],
    toilet: ['每周换一次水', '换水别超过三成', '新水要除氯静置'],
    fears: ['敲缸', '强光突然打开'],
    comfort: ['安静就好'],
    habit: ['过滤和加热别断电', '喂多了比饿着危险', '浮在水面要马上说'],
  },
};
// 分组标题也要按物种换：「厕所 / 遛弯」对鱼和蛇是错的（不遛，也没有厕所）。
const SPECIES_CARE_LABELS = {
  rabbit: { toilet: '厕所 · 打扫' }, guineapig: { toilet: '厕所 · 打扫' },
  chinchilla: { toilet: '打扫 · 沙浴' }, hamster: { toilet: '垫料 · 打扫' },
  bird: { toilet: '清笼 · 放风' }, turtle: { toilet: '换水 · 晒背' },
  reptile: { toilet: '清理 · 垫材' }, fish: { toilet: '换水 · 打理' },
};
function careGroupsFor(species) {
  const sp = String(species || '').trim();
  const preset = SPECIES_CARE_PRESETS[sp];
  const labels = SPECIES_CARE_LABELS[sp] || {};
  if (!preset && !SPECIES_CARE_LABELS[sp]) return CARE_GROUPS;
  return CARE_GROUPS.map((g) => {
    const patch = {};
    if (preset && preset[g.key]) patch.presets = preset[g.key];
    if (labels[g.key]) patch.label = labels[g.key];
    return Object.keys(patch).length ? Object.assign({}, g, patch) : g;
  });
}
// 照护卡上那一行小标题（宿主页面直接拿来显示，别在页面里再手抄一份）
function careLabelFor(species, key) {
  const g = careGroupsFor(species).find((x) => x.key === key);
  return (g && g.label) || '';
}

// ── 差异说明（发现两处值不一致时，保留两份并在这里记一笔，别擅自统一）──────
//   1. 品种：pkg-social/assistant/assistant.js 的 CAT_BREEDS（6 个）/ DOG_BREEDS（7 个）是**短版**，
//      本文件 BREED_CHIPS 是**长版**（各 10 个）。两处场景不同——AI 对话里一次只弹一行 chips，塞 10 个会挤；
//   2. 毛色：pages/pet/pet.js `_colorsFor()` 那份副本已随「TA 是谁」半屏瘦身一起删掉（2026-07-29）——
//      毛色现在唯一的编辑入口是 petdata 档案表单，直接引用本文件，不再有第二份。

module.exports = {
  SPECIES_CHIPS,
  SP_CATDOG, SP_SMALL_MAMMAL, SP_MAMMAL, SP_HERP, SP_EXOTIC, SP_ALL,
  hasVaccine, hasDeworm, SPECIES_LEGAL_TIP,
  EXOTIC_BREEDS,
  CYCLE_CHIPS, cycleChipLabel,
  weightUnitFor, weightUnitOf, weightGrams, weightDefaultFor, roundWeight,
  careNamesFor, symptomChipsFor, careGroupsFor, careLabelFor, SPECIES_SYMPTOM_CHIPS,
  BREED_CHIPS,
  VACCINE_CHIPS,
  DEWORM_CHIPS,
  COLOR_CHIPS,
  SEX_CHIPS,
  STERILIZED_CHIPS,
  SYMPTOM_CHIPS,
  POOP_SHAPES,
  POOP_FLAGS,
  POOP_SAMPLE_FLAGS,
  poopIsAbnormal,
  REMINDER_ITEMS,
  reminderItem,
  reminderItemsFor,
  commonRemindersFor,
  reminderGroupsFor,
  cycleDaysFor,
  isPuppyVaccine,
  cycleLabel,
  nextDueFrom,
  nextDueOrToday,
  nextForDone,
  latestByName,
  currentDueRecords,
  CARE_NAMES,
  CARE_GROUPS,
  breedChipsFor,
  vaccineChipsFor,
  colorChipsFor,
  careGroup,
};
