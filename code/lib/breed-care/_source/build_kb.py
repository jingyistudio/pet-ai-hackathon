# 从调研产出的 breeds.json 生成 lib/breed-care/ 三个常量文件。
# 不手抄任何内容——手抄会引入看不见的错（仓库里踩过：编辑把 join(' ') 的空格写成 NUL 字节）。
import json, collections, os, re

SRC = 'breeds.json'
OUT = '/path/to/repo/lib/breed-care'
B = json.load(open(SRC))
os.makedirs(OUT, exist_ok=True)

def js(s):
    return json.dumps(s, ensure_ascii=False)

# ── 1) 来源去重 ────────────────────────────────────────────────
# 同一个 url 被不同 agent 起了不同 id → 合并成一个（取最短的那个 id，最稳定）
url2ids = collections.defaultdict(list)
for b in B:
    for s in b.get('sources', []):
        url2ids[s['url']].append(s['id'])
canon = {}                      # 旧 id → 规范 id
SOURCES = {}                    # 规范 id → {org,title,url}
for url, ids in url2ids.items():
    cid = sorted(set(ids), key=lambda x: (len(x), x))[0]
    # 同 id 指向多个 url 的，给后来的加后缀，别互相覆盖
    while cid in SOURCES and SOURCES[cid]['url'] != url:
        cid = cid + '-2'
    for i in set(ids):
        canon[(i, url)] = cid
    meta = next(s for b in B for s in b.get('sources', []) if s['url'] == url)
    SOURCES[cid] = {'org': meta['org'], 'title': meta['title'], 'url': url}

# 每个品种：sources 换成 id 列表；risks.source 重映射
missing = []
for b in B:
    idmap = {}
    for s in b.get('sources', []):
        idmap[s['id']] = canon[(s['id'], s['url'])]
    b['_srcids'] = sorted(set(idmap.values()))
    for r in b.get('risks', []):
        old = r.get('source', '')
        if old in idmap:
            r['source'] = idmap[old]
        elif old in SOURCES:
            pass
        else:
            missing.append((b['key'], old))
            r['source'] = ''

print('来源：去重后', len(SOURCES), '条；risks 里指不到来源的', len(missing))
for m in missing[:10]:
    print('   ⚠️', m)

# ── 2) 写 sources.js ───────────────────────────────────────────
lines = ["// lib/breed-care/sources.js — 品种养护知识库的【出处登记表】。自动生成，勿手改。",
         "//   生成器：scratchpad/build_kb.py ← 调研产出 breeds.json（2026-08-12，36 个品种）",
         "//   规则：每条养护要点都要能追到这里的一个 id；界面上出处要能点开给用户自己看。",
         "//   ⚠️ 只收权威机构：AKC / VCA / PDSA / Royal Kennel Club / RSPCA / Blue Cross /",
         "//      International Cat Care / Cornell Feline Health Center / MSD-Merck / WSAVA / 品种俱乐部 / 同行评议期刊。",
         "//      宠物保险公司、宠物食品公司、内容站、百科类 UGC 一律不收（2026-08-12 逐条核验过 99 条链接的教训）。",
         "", "export const SOURCES = {"]
for cid in sorted(SOURCES):
    s = SOURCES[cid]
    lines.append(f"  {js(cid)}: {{ org: {js(s['org'])}, title: {js(s['title'])}, url: {js(s['url'])} }},")
lines += ["};", "",
          "export function sourceOf(id) { return SOURCES[id] || null; }",
          "export function sourcesOf(ids) { return (ids || []).map(sourceOf).filter(Boolean); }",
          "", "export default { SOURCES, sourceOf, sourcesOf };", ""]
open(os.path.join(OUT, 'sources.js'), 'w').write('\n'.join(lines))
print('写出 sources.js', len(SOURCES), '条')

# ── 3) 写 dogs.js / cats.js ────────────────────────────────────
HEAD = {
 'dog': ["// lib/breed-care/dogs.js — 犬种养护知识库（品种 × 四个生命阶段）。自动生成，勿手改。",
         "//   生成器：scratchpad/build_kb.py ← 调研产出 breeds.json（2026-08-12）"],
 'cat': ["// lib/breed-care/cats.js — 猫种养护知识库（品种 × 四个生命阶段）。自动生成，勿手改。",
         "//   生成器：scratchpad/build_kb.py ← 调研产出 breeds.json（2026-08-12）"],
}
COMMON = [
 "//",
 "//   字段：",
 "//     key/aka  匹配键。主人填的品种字符串里【包含即命中】；命中多个时【最长的赢】",
 "//              （所以 '可卡布' 会赢过 '可卡'、'博德牧羊犬' 会赢过 '德牧'，不靠人工排序）。",
 "//     note     一句话品种要点，给提醒引擎叠加用",
 "//     hot/cold/rainy  天气事件叠加要点",
 "//     risks    这个品种【明显高于平均】的健康风险；watch = 主人在家看得到的信号 + 怎么办",
 "//     stages   puppy(幼年) / young(青年) / adult(成年) / senior(老年) 各自的要点",
 "//     cards    可直接显示给主人看的卡片文案（0 emoji、不自贬、不做诊断）",
 "//     myths    新手误区",
 "//     sources  出处 id（对应 sources.js）",
 "//",
 "//   🔒 内容边界：只放公开养护常识，不做诊断、不写药名剂量；涉及病情一律导向兽医。",
 "//      品种伦理问题（折耳的软骨、扁脸犬的呼吸道）如实写，语气负责不指责。",
 "",
]

for sp, var, fn in (('dog', 'DOGS', 'dogs.js'), ('cat', 'CATS', 'cats.js')):
    ent = [b for b in B if b['species'] == sp]
    # 最长键优先：写文件时就按 key 长度降序排，读代码的人一眼看得出意图
    ent.sort(key=lambda b: (-len(b['key']), b['key']))
    out = HEAD[sp] + COMMON + [f"export const {var} = {{"]
    for b in ent:
        out.append(f"  {js(b['key'])}: {{")
        out.append(f"    en: {js(b['en'])}, size: {js(b['size'])}, coat: {js(b.get('coat',''))},")
        if b.get('aka'):
            out.append(f"    aka: {js(b['aka'])},")
        out.append(f"    note: {js(b['note'])},")
        for k in ('hot', 'cold', 'rainy'):
            if b.get(k):
                out.append(f"    {k}: [")
                for t in b[k]:
                    out.append(f"      {js(t)},")
                out.append("    ],")
        if b.get('risks'):
            out.append("    risks: [")
            for r in b['risks']:
                out.append(f"      {{ label: {js(r['label'])}, watch: {js(r['watch'])}, source: {js(r.get('source',''))} }},")
            out.append("    ],")
        st = b.get('stages', {})
        out.append("    stages: {")
        for k in ('puppy', 'young', 'adult', 'senior'):
            out.append(f"      {k}: [")
            for t in st.get(k, []):
                out.append(f"        {js(t)},")
            out.append("      ],")
        out.append("    },")
        if b.get('cards'):
            out.append("    cards: [")
            for c in b['cards']:
                out.append(f"      {{ t: {js(c['t'])}, b: {js(c['b'])} }},")
            out.append("    ],")
        if b.get('topics'):
            out.append("    topics: {")
            for k in ('puppy', 'young', 'adult', 'senior'):
                out.append(f"      {k}: [")
                for t in b['topics'].get(k, []):
                    out.append(f"        {{ chip: {js(t['chip'])}, q: {js(t['q'])} }},")
                out.append("      ],")
            out.append("    },")
        if b.get('myths'):
            out.append("    myths: [")
            for m in b['myths']:
                out.append(f"      {js(m)},")
            out.append("    ],")
        out.append(f"    sources: {js(b['_srcids'])},")
        out.append("  },")
    out += ["};", "", f"export default {var};", ""]
    open(os.path.join(OUT, fn), 'w').write('\n'.join(out))
    print('写出', fn, len(ent), '个品种')
