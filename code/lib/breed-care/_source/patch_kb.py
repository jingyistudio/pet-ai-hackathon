# 按两组核验报告修 breeds.json，然后重跑 build_kb.py 生成代码文件。
# 只改生成源，不手改生成物。
import json, re, sys

B = json.load(open('breeds.json'))
by = {b['key']: b for b in B}
log = []

def L(msg): log.append(msg)

# ── P0-1 花色/毛色不是品种，从 aka 里剥掉 ───────────────────────────
# 「俄罗斯蓝猫」含「蓝猫」→ 会被英短吃掉；「美短银渐层」含「银渐层」→ 也被英短吃掉。
COLOR_WORDS = {'蓝猫', '蓝白', '金渐层', '银渐层', '渐层', '橘猫', '奶牛猫', '三花猫', '玳瑁猫',
               '起司猫', '狸花', '狸花猫', '黄狸', '奶牛', '三花'}
for b in B:
    keep, drop = [], []
    for a in b.get('aka', []):
        (drop if a in COLOR_WORDS else keep).append(a)
    if drop:
        b['aka'] = keep
        L(f"[花色剥离] {b['key']}: 删掉 {drop}")

# ── P0-2 单字/过短别名参与包含匹配太危险 ─────────────────────────
# 「柴」会吃掉「柴狗」；两个字以下的中文别名一律不要。
for b in B:
    keep, drop = [], []
    for a in b.get('aka', []):
        cn = len(re.findall(r'[一-鿿]', a))
        (drop if (cn and cn < 2) else keep).append(a)
    if drop:
        b['aka'] = keep
        L(f"[短别名] {b['key']}: 删掉 {drop}")

# ── P0-3 错别名：「哈巴狗」传统指京巴，不是巴哥 ───────────────────
for b in B:
    for bad in ('哈巴狗', '摩天使'):
        if bad in b.get('aka', []):
            b['aka'] = [a for a in b['aka'] if a != bad]
            L(f"[错别名] {b['key']}: 删掉「{bad}」")

# ── P0-4 大小写归一：英文别名统一小写，去重 ──────────────────────
for b in B:
    seen, out = set(), []
    for a in b.get('aka', []):
        k = a.lower().strip()
        if k in seen: continue
        seen.add(k); out.append(a.strip())
    b['aka'] = out

# ── P0-5 人称统一：三条北方犬的卡片用了第一人称「我」，全库其余是「TA」──
FIRST_PERSON = ['萨摩耶', '哈士奇', '阿拉斯加']
SUBS = [
    (r'别把我当', '别把 TA 当'), (r'牵着我', '牵着 TA'), (r'剃光我', '剃光 TA'),
    (r'给我', '给 TA'), (r'带我', '带 TA'), (r'让我', '让 TA'), (r'陪我', '陪 TA'),
    (r'我的毛', 'TA 的毛'), (r'我的耳朵', 'TA 的耳朵'), (r'我的眼睛', 'TA 的眼睛'),
    (r'替我', '替 TA'), (r'帮我', '帮 TA'), (r'我会', 'TA 会'), (r'我不是', 'TA 不是'),
    (r'我就', 'TA 就'), (r'我要', 'TA 要'), (r'我在', 'TA 在'), (r'我是', 'TA 是'),
    (r'我们家', ''),  # 避免误伤：先不处理这种
]
for k in FIRST_PERSON:
    b = by.get(k)
    if not b: continue
    n = 0
    for c in b.get('cards', []):
        for field in ('t', 'b'):
            before = c[field]
            for pat, rep in SUBS:
                if pat == r'我们家': continue
                c[field] = re.sub(pat, rep, c[field])
            if c[field] != before: n += 1
    left = [c['t'] for c in b.get('cards', []) if re.search(r'(?<![你他她它])我(?![们])', c['t'] + c['b'])]
    L(f"[人称] {k}: 改了 {n} 处；仍含「我」的卡片 {left if left else '无'}")

# ── P1 病名统一 ──────────────────────────────────────────────
NAME_FIX = [('心脏增厚', '心肌增厚'), ('膝盖骨脱位', '髌骨脱位（膝盖骨滑出）'),
            ('股骨头方面的问题', '股骨头坏死'), ('髋关节股骨头问题（Legg-Perthes）', '股骨头坏死')]
cnt = 0
for b in B:
    for r in b.get('risks', []):
        for a, c in NAME_FIX:
            if a in r['label']:
                r['label'] = r['label'].replace(a, c); cnt += 1
L(f"[病名统一] 改了 {cnt} 处")

# ── P1 诊断性断言软化：把「这是X」改成「很可能是X，请让兽医确认」──────
SOFTEN = [
    ('这是小型犬常见的膝盖骨滑脱。', '这很可能是小型犬常见的膝盖骨滑脱，请让兽医摸一次确认。'),
    ('是博美最常遇到的一件事——膝盖骨滑出去了。', '很可能是膝盖骨滑出去了，这在博美并不少见，请让兽医摸一次确认。'),
]
cnt = 0
for b in B:
    for c in b.get('cards', []):
        for a, r in SOFTEN:
            if a in c['b']:
                c['b'] = c['b'].replace(a, r); cnt += 1
L(f"[软化断言] 改了 {cnt} 处")

# ── 出处更正（来自 221 条逐条核验）────────────────────────────
SRC_FIX = {
    'pubmed-dnm1-eic': {'org': 'The Veterinary Journal'},
    'vetcompass-skinfold-dermatitis': {'org': 'Scientific Reports'},
    'pmc-nad-pla2g6': {'org': 'Canine Medicine and Genetics'},
    'vetcompass-beagle': {'org': 'Companion Animal Health and Genetics'},
    'merck-aortic-stenosis': {'title': 'Stenosis of the Semilunar Valves in Animals',
                              'url': 'https://www.merckvetmanual.com/circulatory-system/congenital-and-inherited-anomalies-of-the-cardiovascular-system/stenosis-of-the-semilunar-valves-in-animals'},
    'akc-double-coat': {'title': 'Double-Coated Dogs: What the Double-Coat Does for Breeds'},
    'akc-shaving': {'title': 'Should You Shave Your Dog in the Summer?'},
    'pca-poodle-health': {'title': 'Health Concerns', 'url': 'https://www.poodleclubofamerica.org/health-concerns/'},
    'pdsa-poodle': {'title': 'Poodle (标准贵宾) — 注意：此页是标准贵宾，体重/体型/运动量不适用于玩具贵宾'},
}
cnt = 0
for b in B:
    for s in b.get('sources', []):
        f = SRC_FIX.get(s['id'])
        if f:
            s.update(f); cnt += 1
L(f"[出处更正] 改了 {cnt} 处")

json.dump(B, open('breeds.json', 'w'), ensure_ascii=False, indent=1)
print('\n'.join(log))
print(f'\n已写回 breeds.json（{len(B)} 个品种）')
