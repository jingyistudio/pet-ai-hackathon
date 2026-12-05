// lib/kb/sources.js — 养宠知识词条的【来源登记表】。
//   词条里只写来源 id（如 'wsava-vax'），要展示时来这里取全称。
//   规矩（PET_KB_PLAN §4）：答案一律【自己重写】，不复制原文；每条词条必须挂至少一个来源。
//   🔴 绝不收录小红书等 UGC 平台的答案——那上面带货和错误信息很多，搬进来等于把别人的错误变成我们的错误。
//     UGC 平台只用来挖「用户在问什么」。

const SOURCES = {
  'wsava-vax': {
    name: 'WSAVA 犬猫疫苗接种指南（2024 版）',
    short: '全球兽医协会疫苗指南',
    url: 'https://wsava.org/global-guidelines/vaccination-guidelines/',
  },
  'wsava-nutrition': {
    name: 'WSAVA 全球营养指南',
    short: '全球兽医协会营养指南',
    url: 'https://wsava.org/global-guidelines/global-nutrition-guidelines/',
  },
  'aspca-toxic': {
    name: 'ASPCA 动物中毒控制中心 · 宠物不能吃的人类食物',
    short: '美国防止虐待动物协会中毒控制中心',
    url: 'https://www.aspca.org/pet-care/animal-poison-control/people-foods-avoid-feeding-your-pets',
  },
  'esccap-worm': {
    name: 'ESCCAP 犬猫驱虫控制指南（第 7 版，2025）',
    short: '欧洲犬猫寄生虫控制指南',
    url: 'https://www.esccap.org/',
  },
  'aaha-life': {
    name: 'AAHA 犬猫生命阶段指南',
    short: '美国动物医院协会生命阶段指南',
    url: 'https://www.aaha.org/resources/',
  },
  'merck-vet': {
    name: '默克兽医手册（宠物主人版）',
    short: '默克兽医手册',
    url: 'https://www.merckvetmanual.com/pet-owners',
  },
  'cornell-feline': {
    name: '康奈尔大学猫科健康中心',
    short: '康奈尔猫科健康中心',
    url: 'https://www.vet.cornell.edu/departments-centers-and-institutes/cornell-feline-health-center',
  },
  'cn-animal-law': {
    name: '《中华人民共和国动物防疫法》（2021 修订）',
    short: '国内动物防疫法',
    url: 'https://www.moa.gov.cn/gk/zcfg/fl/202104/t20210425_6366545.htm',
  },
  'common-care': {
    name: '通行养护常识',
    short: '通行养护常识',
    url: '',
  },
};

// 来源 id → 一句可以放进回答里的出处说法（给模型用，别太长）。
function sourceLabel(id) {
  const s = SOURCES[id];
  return s ? s.short : '';
}

// 一条词条的所有来源 → 一句话（去重、最多两个，超过就说「等」）。
function sourceLine(ids) {
  const list = (Array.isArray(ids) ? ids : [ids])
    .map(sourceLabel)
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i);
  if (!list.length) return '';
  if (list.length <= 2) return list.join('、');
  return list.slice(0, 2).join('、') + '等';
}

export { SOURCES, sourceLabel, sourceLine };
export default { SOURCES, sourceLabel, sourceLine };
