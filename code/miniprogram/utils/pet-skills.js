//   挑了以后三处显示同一份：主人主页右排（替换写死的「撒娇 / 蹦跳」）、照护卡舞台右边、
//   点一下都是同一个反应：TA 蹦一下、说一句「我会握手哦」——不是真的握手动画（逐项做视频要花出片的钱）。
//
// 🔴 这份清单和后台 lib/pet-skills.js 必须逐字一致（后台只收清单里的词，这边多一个词就会「点了存不上」）。
//    改一边就改另一边，scripts/test-pet-skills.mjs 会对两份。
//    按钮下面的字最多 4 个（40px 圆钮下 10px 字，照护卡实测 4 个字放得下）。
//    狗、猫之外的物种先不开这一项（主人主页右排照旧「撒娇 / 蹦跳 / 教把戏」）。

const SKILLS_BY_SPECIES = {
  dog: ['坐下', '握手', '趴下', '等一下', '转圈', '击掌', '作揖', '随叫随到', '捡球', '定点如厕'],
  cat: ['击掌', '握手', '坐下', '转圈', '随叫随到', '让抱抱', '用猫砂盆'],
};

const MAX_SKILLS = 3;

// 每样本领的圆钮图标（assets/icons，线性描边，见 UI_ICON_PLAYBOOK）；清单外的词兜底爪印。
const SKILL_ICON = {
  '坐下': 'armchair', '握手': 'paw', '趴下': 'chevrons-down', '等一下': 'hourglass', '转圈': 'refresh',
  '击掌': 'hand-stop', '作揖': 'pray', '随叫随到': 'bell', '捡球': 'ball-tennis', '定点如厕': 'litter',
  '让抱抱': 'heart', '用猫砂盆': 'litter',
};

const KNOWN = Object.keys(SKILLS_BY_SPECIES).reduce((all, sp) => all.concat(SKILLS_BY_SPECIES[sp]), []);

function iconOf(label) { return '/assets/icons/' + (SKILL_ICON[label] || 'paw') + '.svg'; }

// 这个物种能挑哪几样（按清单顺序）；不支持的物种给空数组。
function skillOptions(species) { return (SKILLS_BY_SPECIES[String(species || '').trim()] || []).slice(); }
function supportsSkills(species) { return skillOptions(species).length > 0; }

// 后台给的一串词 → 只认清单里的词、去重、最多 3 样（和后台 cleanSkills 同一个口径）。不是数组＝没挑。
function cleanLabels(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((s) => {
    const t = String(s == null ? '' : s).trim();
    if (t && KNOWN.indexOf(t) >= 0 && out.indexOf(t) < 0 && out.length < MAX_SKILLS) out.push(t);
  });
  return out;
}

// 圆钮要的 [{label, icon}]
function normalizeSkills(list) {
  return cleanLabels(list).map((label) => ({ label, icon: iconOf(label) }));
}

// 点本领时 TA 说的那句（三处同一句）
function skillLine(label) { return '我会' + label + '哦'; }

module.exports = { SKILLS_BY_SPECIES, MAX_SKILLS, skillOptions, supportsSkills, cleanLabels, normalizeSkills, iconOf, skillLine };
