const today = new Date().toISOString().slice(0, 10);

const prompts = {
  image: {
    title: "image-v1",
    body: ({ petName, traits }) => `参考图:
- 上传宠物正面照片
- 上传宠物侧面或全身照片

宠物信息:
这是一只宠物, 名字叫 ${petName || "[宠物名字]"}。
外观特征:
${traits || "[填写毛色、花纹、眼睛颜色、鼻子颜色、体型和特殊标记]"}

要求:
保持参考图的毛色、花纹、五官、眼睛颜色、鼻子颜色、体型和特殊标记一致。
不要改变品种, 不要加衣服, 不要加项圈, 不要加任何配饰。

风格:
高质量 3D 角色渲染, 柔和毛发质感, 高端可爱, 治愈感, 干净背景,
完整身体, 居中构图, 适合移动端宠物名片和社交分享海报。

输出:
单只宠物, 透明或干净浅色背景, 不要文字, 不要边框, 不要水印。

负面约束:
不要拟人化, 不要穿衣服, 不要变成其他品种, 不要换毛色,
不要改变眼睛颜色, 不要增加项圈或蝴蝶结,
不要背景复杂, 不要出现第二只动物, 不要文字, 不要水印。`,
  },
  idle: {
    title: "video-idle-v1",
    body: ({ petName }) => videoPrompt(
      petName,
      "这只宠物安静地坐着或趴着, 缓慢轻柔地呼吸, 胸口微微起伏, 偶尔慢慢眨一下眼睛, 耳朵轻微抖动, 慵懒满足的样子。动作非常轻, 适合做 3-5 秒无缝循环待机视频。"
    ),
  },
  nuzzle: {
    title: "video-nuzzle-v1",
    body: ({ petName }) => videoPrompt(
      petName,
      "这只宠物舒服地眯起眼睛, 头轻轻歪向一侧, 露出信任放松的表情, 像在享受被主人抚摸。动作轻柔亲昵, 2-3 秒, 最后自然回到原位。"
    ),
  },
  bounce: {
    title: "video-bounce-v1",
    body: ({ petName }) => videoPrompt(
      petName,
      "这只宠物突然来了精神, 眼睛微微睁大, 轻快地向上跳一下或向前扑一下, 充满活力和俏皮感, 然后自然回到原位。动作不要夸张, 不要变形, 2-3 秒。"
    ),
  },
  tilt: {
    title: "video-tilt-v1",
    body: ({ petName }) => videoPrompt(
      petName,
      "这只宠物好奇地歪着头看向镜头, 眼睛专注, 耳朵轻轻转动, 一副呆萌探询的样子, 像在回应主人的呼唤。动作小而自然, 2-3 秒, 最后停在可爱的表情上。"
    ),
  },
};

function videoPrompt(petName, action) {
  return `参考图:
上传 ${petName || "[宠物名字]"} 的专属形象图

通用要求:
严格保持参考图的外观、毛色、花纹、眼睛、鼻子、体型不变。
镜头固定, 背景不变, 动作幅度小而自然。
不要肢体扭曲, 不要变形, 不要改变面部特征, 不要出现第二只动物。
视频适合移动端宠物名片, 短、干净、治愈、可循环。

本段动作:
${action}

负面约束:
不要改变毛色、脸型、眼睛颜色或身体比例。
不要出现第二只动物, 不要出现人手, 不要加文字、水印、道具、项圈或衣服。`;
}

const scoreItems = [
  ["likeness", "像本人", 4],
  ["style", "风格适配", 4],
  ["motion", "动作自然", 4],
  ["identity", "身份稳定", 4],
  ["loop", "循环/切换", 3],
  ["product", "产品可用", 4],
];

const state = {
  activePrompt: "image",
  mediaFiles: {
    image: "assets/mimi.png",
    idle: "assets/mimi-idle.webm",
    nuzzle: "assets/mimi-nuzzle.webm",
    bounce: "assets/mimi-bounce.webm",
    tilt: "assets/mimi-tilt.webm",
  },
};

const els = {
  petName: document.querySelector("#petNameInput"),
  provider: document.querySelector("#providerSelect"),
  date: document.querySelector("#dateInput"),
  budget: document.querySelector("#budgetInput"),
  traits: document.querySelector("#traitsInput"),
  promptTitle: document.querySelector("#promptTitle"),
  promptOutput: document.querySelector("#promptOutput"),
  copyPrompt: document.querySelector("#copyPromptButton"),
  imageFile: document.querySelector("#imageFileInput"),
  petImage: document.querySelector("#petImagePreview"),
  mediaSummary: document.querySelector("#mediaSummary"),
  scoreGrid: document.querySelector("#scoreGrid"),
  imageCost: document.querySelector("#imageCostInput"),
  videoCost: document.querySelector("#videoCostInput"),
  drawCount: document.querySelector("#drawCountInput"),
  averageScore: document.querySelector("#averageScore"),
  totalCost: document.querySelector("#totalCost"),
  recommendation: document.querySelector("#recommendation"),
  notes: document.querySelector("#notesInput"),
  markdown: document.querySelector("#markdownOutput"),
};

els.date.value = today;

function renderScores() {
  els.scoreGrid.innerHTML = scoreItems
    .map(([key, label, value]) => `
      <article class="score-card">
        <header>
          <strong>${label}</strong>
          <strong id="${key}Value">${value}</strong>
        </header>
        <input type="range" min="1" max="5" step="1" value="${value}" data-score="${key}" aria-label="${label}" />
      </article>
    `)
    .join("");
}

function currentPromptContext() {
  return {
    petName: els.petName.value.trim(),
    traits: els.traits.value.trim(),
  };
}

function renderPrompt() {
  const prompt = prompts[state.activePrompt];
  els.promptTitle.textContent = prompt.title;
  els.promptOutput.value = prompt.body(currentPromptContext());
}

function getScores() {
  return [...document.querySelectorAll("[data-score]")].map((input) => ({
    key: input.dataset.score,
    label: scoreItems.find(([key]) => key === input.dataset.score)[1],
    value: Number(input.value),
  }));
}

function updateVerdict() {
  const scores = getScores();
  scores.forEach((score) => {
    document.querySelector(`#${score.key}Value`).textContent = score.value;
  });

  const average = scores.reduce((sum, score) => sum + score.value, 0) / scores.length;
  const totalCost = Number(els.imageCost.value || 0) + Number(els.videoCost.value || 0);
  const budget = Number(els.budget.value || 0);

  els.averageScore.textContent = average.toFixed(1);
  els.totalCost.textContent = totalCost.toFixed(2);

  let recommendation = "可继续小样本横测";
  if (average >= 4.2 && (!budget || totalCost <= budget)) {
    recommendation = "候选服务, 可以准备 API spike";
  } else if (average < 3.2) {
    recommendation = "先换 prompt 或重抽";
  } else if (budget && totalCost > budget) {
    recommendation = "质量可看, 但成本需压低";
  }
  els.recommendation.textContent = recommendation;

  renderMarkdown();
}

function renderMarkdown() {
  const scores = getScores();
  const totalCost = Number(els.imageCost.value || 0) + Number(els.videoCost.value || 0);
  const runName = `${els.date.value}-${slugify(els.petName.value)}-${slugify(els.provider.value)}`;

  els.markdown.textContent = `# ${els.petName.value || "未命名宠物"} AI 生成测试记录

- 测试目录建议: \`generation-runs/${runName}/\`
- 日期: ${els.date.value}
- 服务商: ${els.provider.value}
- 预算上限: ${els.budget.value || "未设置"}
- 图生图成本: ${els.imageCost.value || 0}
- 视频总成本: ${els.videoCost.value || 0}
- 总抽卡次数: ${els.drawCount.value || 0}
- 总成本: ${totalCost.toFixed(2)}
- 建议: ${els.recommendation.textContent}

## 宠物关键特征

${els.traits.value || "待补"}

## Prompt 版本

- image: image-v1
- idle: video-idle-v1
- nuzzle: video-nuzzle-v1
- bounce: video-bounce-v1
- tilt: video-tilt-v1

## 质量评分

| 指标 | 分数 |
|---|---:|
${scores.map((score) => `| ${score.label} | ${score.value} |`).join("\n")}

## 素材记录

| 类型 | 文件 |
|---|---|
| image | ${state.mediaFiles.image} |
| idle | ${state.mediaFiles.idle} |
| nuzzle | ${state.mediaFiles.nuzzle} |
| bounce | ${state.mediaFiles.bounce} |
| tilt | ${state.mediaFiles.tilt} |

## 结论

${els.notes.value || "待补"}
`;
}

function slugify(value) {
  return String(value || "unknown")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "unknown";
}

async function copyText(text, button) {
  await navigator.clipboard.writeText(text);
  const previous = button.textContent;
  button.textContent = "已复制";
  window.setTimeout(() => {
    button.textContent = previous;
  }, 1200);
}

function wireEvents() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
      tab.classList.add("active");
      state.activePrompt = tab.dataset.prompt;
      renderPrompt();
    });
  });

  [els.petName, els.traits].forEach((input) => {
    input.addEventListener("input", () => {
      renderPrompt();
      renderMarkdown();
    });
  });

  [els.provider, els.date, els.budget, els.imageCost, els.videoCost, els.drawCount, els.notes].forEach((input) => {
    input.addEventListener("input", updateVerdict);
  });

  els.copyPrompt.addEventListener("click", () => copyText(els.promptOutput.value, els.copyPrompt));
  document.querySelector("#copyMarkdownButton").addEventListener("click", () => copyText(els.markdown.textContent, document.querySelector("#copyMarkdownButton")));
  document.querySelector("#exportMarkdownButton").addEventListener("click", () => copyText(els.markdown.textContent, document.querySelector("#exportMarkdownButton")));

  document.querySelector("#newRunButton").addEventListener("click", () => {
    els.petName.value = "";
    els.traits.value = "";
    els.imageCost.value = 0;
    els.videoCost.value = 0;
    els.drawCount.value = 0;
    els.notes.value = "";
    renderPrompt();
    updateVerdict();
  });

  document.querySelector("#loadDemoButton").addEventListener("click", () => {
    els.petName.value = "咪咪";
    els.provider.value = "Nano Banana + 手动视频服务";
    els.traits.value = "橘白短毛猫, 背部橘色虎斑, 白胸白肚, 四只白袜, 绿色眼睛, 粉色鼻子, 成年猫体态。";
    els.notes.value = "咪咪素材作为 demo 可用于前端播放和工作台演示。正式横测时记录每段抽卡次数、成本、耗时和失败原因。";
    els.petImage.src = "../../assets/mimi.png";
    document.querySelector("#idleVideo").src = "../../assets/mimi-idle.webm";
    document.querySelector("#nuzzleVideo").src = "../../assets/mimi-nuzzle.webm";
    document.querySelector("#bounceVideo").src = "../../assets/mimi-bounce.webm";
    document.querySelector("#tiltVideo").src = "../../assets/mimi-tilt.webm";
    state.mediaFiles = {
      image: "assets/mimi.png",
      idle: "assets/mimi-idle.webm",
      nuzzle: "assets/mimi-nuzzle.webm",
      bounce: "assets/mimi-bounce.webm",
      tilt: "assets/mimi-tilt.webm",
    };
    els.mediaSummary.textContent = "已载入 5 个示例素材";
    renderPrompt();
    updateVerdict();
  });

  els.imageFile.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    els.petImage.src = URL.createObjectURL(file);
    state.mediaFiles.image = file.name;
    els.mediaSummary.textContent = "已载入本地测试素材";
    renderMarkdown();
  });

  document.querySelectorAll(".video-input").forEach((input) => {
    input.addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      const action = input.dataset.action;
      document.querySelector(`#${action}Video`).src = URL.createObjectURL(file);
      state.mediaFiles[action] = file.name;
      els.mediaSummary.textContent = "已载入本地测试素材";
      renderMarkdown();
    });
  });

  els.scoreGrid.addEventListener("input", updateVerdict);
}

renderScores();
renderPrompt();
wireEvents();
updateVerdict();
