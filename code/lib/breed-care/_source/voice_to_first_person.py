# -*- coding: utf-8 -*-
"""品种手册改成宠物第一人称。只动人称和口吻，绝不动事实。

🔴 上次踩的坑（2026-08-12，改坏 22 张卡）：源文里 TA 是带空格写的「 TA 」，
   直接把 'TA' 换成 '我' 会留下「让 我凉下来」这种多余空格。所以必须连空格一起吃掉。
🔴 「要留心的」(risks) 一个字不动——那段写的是什么时候该送医院，用撒娇口吻说会被当可爱话滑过去。
"""
import json, re, sys

CJK = r'一-鿿'

# 机器改不对、必须手写的句子（都是「把品种当成自己」）。
OVERRIDE = [
 ('我是最容易悄悄发胖的品种之一，', '我们这个品种最容易悄悄发胖，'),
 ('我是最容易长尿路结石的犬种之一，', '我们这个品种最容易长尿路结石，'),
 ('我是眼睛需要长期关注的犬种。', '我们这个品种的眼睛要长期关注。'),
 ('我是心脏需要长期跟进的品种之一，', '我们这个品种的心脏要长期跟进，'),
 ('我是胃扭转的高风险品种。', '我们这个品种是胃扭转的高风险。'),
 ('我是心肌病的高发品种，', '我们这个品种是心肌病的高发，'),
 ('我是青光眼的高发品种。', '我们这个品种是青光眼的高发。'),
 ('我是心脏要重点关注的品种。', '我们这个品种的心脏要重点关注。'),
 # 泰迪根本不是一个品种，是贵宾犬的一种美容造型——这句不能用第一人称
 ('我是贵宾犬的美容造型，', '泰迪是贵宾犬的一种美容造型，'),
 # 折耳：显性遗传说的是那个基因，不是这只猫
 ('我是显性遗传，只要耳朵折着就带着这个变异。', '我耳朵折着这件事是显性遗传，只要折着就带着这个变异。'),
]

def to_first_person(s: str, names=()) -> str:
    if not s: return s
    # ⓪ 句首直接叫品种名的（「雪纳瑞天生血脂容易偏高」）→「我」。
    #    只吃句首，句中出现品种名多半是在做对比（「跟柯基不一样」），不能动。
    for nm in sorted(names, key=len, reverse=True):
        if nm and s.startswith(nm):
            rest = s[len(nm):]
            if rest[:1] in '的是天就会容易特别很也都最，':      # 后面接得上才换，防「雪纳瑞犬舍」这种
                s = '我' + rest
            break
    # ① TA → 我：连两侧空格一起吃掉（这就是上次的坑）
    s = re.sub(r'[ 　]*TA[ 　]*', '我', s)
    # ② 品种通称
    s = s.replace('这个品种', '我们这个品种').replace('这种狗', '我们这种狗').replace('这类狗', '我们这类狗')
    s = re.sub(r'^它们', '我们', s)
    # ③ 对主人的称呼
    s = s.replace('你的狗', '我').replace('你家狗', '我').replace('你的猫', '我').replace('你家猫', '我')
    # ④ 收尾：中文之间不该留空格（防任何一步留下缝）
    s = re.sub(rf'(?<=[{CJK}，。、；：！？「」（）])[ 　]+(?=[{CJK}，。、；：！？「」（）])', '', s)
    s = re.sub(r'我我+', '我', s)          # 「我 我们」这类叠字
    s = re.sub(r'我们我们+', '我们', s)
    # ④b 句中泛指品种的地方补「我们」：同一张卡里前面说「我」、后面又说「哈士奇」＝人称打架。
    #    加「我们」既统一了口吻，又保住品种名这个信息（读者需要知道说的是哪个品种）。
    #    ⚠️ 三种情况不动：① 已经有「我们」② 前面是「是/说一句/叫/像」(宠物自报品种，本来就对)
    #    ③ 后面接「的」(定语，如「哈士奇的全国犬会」加了我们会怪)
    for nm in sorted(names, key=len, reverse=True):
        if not nm or nm not in s: continue
        s = re.sub(rf'(^|[，。；：、）」])(?<!我们){re.escape(nm)}(?![的犬猫])',
                   lambda m: m.group(1) + '我们' + nm, s)
        break
    # ④c 手写覆盖：「我是…品种/犬种」＝一只狗说自己是一个品种，语义就不对。
    #     「我是双层被毛」「我是话痨」这类说的是特征，是对的，不在此列。
    for a, b2 in OVERRIDE:
        if a in s: s = s.replace(a, b2)
    # ⑤ 误区那两个词换成人话（页面按 → 拆成上下两行）
    s = s.replace('误区：', '常听人说：').replace('事实：', '其实：')
    return s

# 事实指纹：数字、单位、时长、医学名词——转换前后必须完全一致
FACT = re.compile(r'\d+(?:\.\d+)?|[一二三四五六七八九十两半]+(?=[天周月年岁次顿克斤度分钟小时])|'
                  r'疫苗|驱虫|绝育|结石|胰腺炎|癫痫|髋|膝|心脏|肾|肝|甲状腺|白内障|青光眼|视网膜|'
                  r'皮炎|过敏|中暑|骨折|脱臼|晕厥|贫血|糖尿|肿瘤|寄生虫|兽医|医院|X光|B超|化验')
def facts(s): return FACT.findall(s or '')

if __name__ == '__main__':
    d = json.load(open('breeds.json', encoding='utf8'))
    breeds = d if isinstance(d, list) else list(d.values())
    changed = 0; checked = 0; bad = []
    for b in breeds:
        names = [b.get('key','')] + list(b.get('aka') or [])
        def conv(s, names=names):
            global changed, checked
            checked += 1
            n = to_first_person(s, names)
            if facts(n) != facts(s):
                bad.append((s, n)); return s          # 事实变了 → 原样退回，绝不放行
            if n != s: changed += 1
            return n
        b['note'] = conv(b.get('note', ''))
        for c in b.get('cards', []):
            c['t'] = conv(c.get('t', '')); c['b'] = conv(c.get('b', ''))
        for st in (b.get('stages') or {}):
            b['stages'][st] = [conv(x) for x in b['stages'][st]]
        b['myths'] = [conv(x) for x in b.get('myths', [])]
        # risks 刻意跳过（见抬头）
    if '--write' in sys.argv:
        json.dump(d, open('breeds.json','w',encoding='utf8'), ensure_ascii=False, indent=1)
    print(f'扫过 {checked} 条 · 真正改动 {changed} 条 · 事实被改而退回 {len(bad)} 条')
    for s,n in bad[:5]: print('  ⚠️ 退回:', s[:40], '→', n[:40])
