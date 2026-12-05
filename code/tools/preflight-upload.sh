#!/bin/bash
# 上传体验版 / 正式版之前，先跑这一个命令。
#
# 为什么要有它（2026-07-31 血的教训）：
#   上一次上传是从一个「有 42 个未提交改动」的目录传的，那份改进只存在于
#   那台电脑的工作区。后果：线上跑的 ≠ 仓库里的，任何人拉下来都跟真机对不上，
#   而且**零报错**，只能靠肉眼比对才发现。前后耗掉大半天。
#
# 这个脚本就干三件事：确认目录对、确认没有没提交的东西、确认跟远程一致。
# 任何一条不过就红字拦住，别上传。

set -u
cd "$(dirname "$0")/.." || exit 1
FAIL=0
ok(){ printf "  \033[32m✅\033[0m %s\n" "$1"; }
bad(){ printf "  \033[31m❌ %s\033[0m\n" "$1"; FAIL=1; }
warn(){ printf "  \033[33m⚠️\033[0m  %s\n" "$1"; }

echo ""
echo "════════ 上传前自检 ════════"
echo "  目录: $(pwd)"
echo ""

# ① 这个目录是不是小程序目录（不是 HTML 原型那条线）
if [ -f miniprogram/app.json ]; then
  ok "是小程序目录"
else
  bad "这里没有小程序（miniprogram/app.json 不存在）——你可能开错目录了"
fi

# ② 工作区必须干净：有没提交的东西就上传 = 线上跑着仓库里没有的代码
DIRTY=$(git status --porcelain miniprogram/ 2>/dev/null | grep -v "project.config.json\|project.private.config.json" | wc -l | tr -d ' ')
if [ "$DIRTY" -eq 0 ]; then
  ok "小程序代码没有未提交的改动"
else
  bad "有 $DIRTY 个改动还没提交 —— 传上去的代码仓库里没有，将来没人能复现！"
  git status --porcelain miniprogram/ | grep -v "project.config" | head -8 | sed 's/^/       /'
  echo "       → 先 git add 这些文件并提交，或者确认它们不该上传"
fi

# ③ 跟远程一致：本地领先 = 别人拉不到你传的这版
git fetch origin feature/mp-china -q 2>/dev/null
AHEAD=$(git log --oneline origin/feature/mp-china..HEAD 2>/dev/null | wc -l | tr -d ' ')
BEHIND=$(git log --oneline HEAD..origin/feature/mp-china 2>/dev/null | wc -l | tr -d ' ')
if [ "$AHEAD" -eq 0 ] && [ "$BEHIND" -eq 0 ]; then
  ok "和主仓完全同步"
else
  [ "$AHEAD" -gt 0 ] && bad "本地有 $AHEAD 个提交还没推上去 —— 先 git push origin HEAD:feature/mp-china"
  [ "$BEHIND" -gt 0 ] && warn "落后主仓 $BEHIND 个提交（别人推了新东西，考虑先合并）"
fi

# ④ 只该有一个小程序工作目录（多了就会重演"开错目录"）
WT=$(git worktree list | grep -c "worktrees/")
if [ "$WT" -le 1 ]; then
  ok "只有一个小程序工作目录，不会开错"
else
  warn "有 $WT 个工作目录，注意别开错："
  git worktree list | grep "worktrees/" | sed 's/^/       /'
fi

# ⑤ 所有 js 语法过一遍（wxml 引用不存在的东西不报错，js 语法错会白屏）
BADJS=0
for f in $(find miniprogram/pages miniprogram/utils miniprogram/components -name "*.js" 2>/dev/null); do
  node --check "$f" >/dev/null 2>&1 || { echo "       语法错: $f"; BADJS=1; }
done
[ $BADJS -eq 0 ] && ok "全部 js 语法通过" || bad "有 js 语法错误，上传后会白屏"

# ⑥ app.json 注册的页面文件都在（少一个 = 那页点进去空白）
MISS=$(python3 -c "
import json,os
d=json.load(open('miniprogram/app.json'))
m=[p for p in d.get('pages',[]) if not os.path.exists('miniprogram/'+p+'.js')]
print(len(m)); [print('       缺:',x) for x in m]
" 2>/dev/null | head -6)
if [ "$(echo "$MISS" | head -1)" = "0" ]; then
  ok "app.json 注册的页面文件都在"
else
  bad "有页面注册了但文件不存在"; echo "$MISS" | tail -n +2
fi

# ⑦ 布局体检：抓「文字撑出按钮 / 按钮缩成小块 / 输入框裁字」这类看得见的丑
#    —— 这些语法完全合法、编译不报错，只能靠规则查（2026-08-04 加，起因是同类问题连出两次）
if node tools/check-layout.cjs >/tmp/mm-layout.txt 2>&1; then
  ok "布局体检通过（按钮宽度 / 输入框高度）"
else
  bad "布局有问题，会看得见地丑："
  grep -E "⚠️|       " /tmp/mm-layout.txt | head -12 | sed 's/^/    /'
fi

echo ""
if [ $FAIL -eq 0 ]; then
  printf "  \033[32m════ 全部通过，可以上传 ════\033[0m\n\n"
  exit 0
else
  printf "  \033[31m════ 有问题，先别传 ════\033[0m\n\n"
  exit 1
fi
