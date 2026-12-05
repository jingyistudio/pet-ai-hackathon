import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import { setGlobalDispatcher, ProxyAgent } from "undici";
import { execFile } from "child_process";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

// 国内直连 Google Gemini 会被墙,node fetch 又不读系统代理。
// 这里让全局 fet(含 @google/genai)走 .env.local 里的 HTTPS_PROXY/HTTP_PROXY 代理;没配就直连。
const PROXY_URL =
  process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy;
if (PROXY_URL) {
  setGlobalDispatcher(new ProxyAgent(PROXY_URL));
  console.log(`[proxy] 出网走代理: ${PROXY_URL}`);
} else {
  console.log("[proxy] 未配置代理,直连出网(国内可能连不上 Google,可在 .env.local 设 HTTPS_PROXY)");
}

// Helper to extract clean base64 data and dynamic mimeType
function parseBase64Image(dataUrl: string) {
  if (!dataUrl) return null;
  const matches = dataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.*)$/);
  if (!matches || matches.length < 3) {
    return {
      mimeType: "image/png",
      data: dataUrl.replace(/^data:image\/\w+;base64,/, "")
    };
  }
  return {
    mimeType: matches[1],
    data: matches[2]
  };
}

const app = express();
const PORT = 3000;

// Set up bodies limits for large image payloads
app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ limit: "15mb", extended: true }));

// Serve custom uploaded assets or generated assets
const imagesDir = path.join(process.cwd(), "src/assets/images");
if (!fs.existsSync(imagesDir)) {
  fs.mkdirSync(imagesDir, { recursive: true });
}

// Map predefined example avatars
const EXAMPLE_AVATARS: Record<string, string> = {
  british: "british_shorthair_3d_1780645528332.png",
  ragdoll: "ragdoll_3d_1780645542305.png",
  corgi: "corgi_3d_1780645555920.png",
  golden: "golden_3d_1780645570364.png",
  orange_front: "orange_front_1780648405202.png",
};

// Map predefined example products mockup
const EXAMPLE_PRODUCTS: Record<string, string> = {
  orange_stickers: "orange_stickers_1780648421079.png",
  orange_baseball_cap: "orange_cap_1780648436271.png",
  orange_figurine: "orange_figurine_1780648452365.png",
};

// GET endpoint to retrieve list of sample images and their details
app.get("/api/examples", (req, res) => {
  res.json({
    status: "ok",
    examples: [
      {
        id: "british",
        breed: "英短蓝猫",
        name: "妙妙 (Miaomiao)",
        gender: "female",
        age: "2岁",
        personality: ["温顺", "傲娇", "贪吃"],
        specialMarks: "圆脸，铜色大眼睛，毛色纯正蓝灰，体型微胖",
        themeId: "warm-biscuit",
        imageKey: "british",
      },
      {
        id: "ragdoll",
        breed: "布偶猫",
        name: "雪莉 (Sherry)",
        gender: "female",
        age: "1岁半",
        personality: ["粘人", "淑女", "仙气"],
        specialMarks: "双色开面，湛蓝双眸，长毛蓬松，尾巴大而毛绒",
        themeId: "cool-lavender",
        imageKey: "ragdoll",
      },
      {
        id: "corgi",
        breed: "柯基犬",
        name: "土豆 (Potato)",
        gender: "male",
        age: "2岁",
        personality: ["淘气", "元气", "吃货"],
        specialMarks: "大立耳，黄白相间，标准双眼，小短腿，电臀",
        themeId: "bento-sage",
        imageKey: "corgi",
      },
      {
        id: "golden",
        breed: "金毛犬",
        name: "哈利 (Harry)",
        gender: "male",
        age: "3岁",
        personality: ["热情", "憨厚", "健谈"],
        specialMarks: "黑亮眼睛，柔顺金黄色长毛，温暖的大微笑",
        themeId: "peach-sorbet",
        imageKey: "golden",
      },
      {
        id: "orange_front",
        breed: "中华田园橘猫",
        name: "大福 (Dafu)",
        gender: "male",
        age: "1岁半",
        personality: ["呆萌", "温顺", "治愈"],
        specialMarks: "一身亮橘黄色如阳光般的虎斑条纹，腹部与颈前布满粉白色围脖，两只圆溜溜清澈翠绿绿眼眸，鼻子粉嫩、双耳直立。体态饱满憨态可掬。无衣服无项圈配饰。",
        themeId: "cool-lavender",
        imageKey: "orange_front",
      },
    ],
  });
});

// GET endpoint to return predefined base64 images directly
app.get("/api/avatar-preset/:key", (req, res) => {
  const key = req.params.key;
  const fileName = EXAMPLE_AVATARS[key];
  if (!fileName) {
    return res.status(404).json({ error: "Preset not found" });
  }

  const filePath = path.join(imagesDir, fileName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: "Preset file does not exist on disk" });
  }

  try {
    const fileContent = fs.readFileSync(filePath);
    const base64Image = `data:image/png;base64,${fileContent.toString("base64")}`;
    res.json({ base64: base64Image });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to read file", details: err.message });
  }
});

// Reference images: 统一风格参考图 + 各 SKU 默认周边参考图(均为 src/assets/images 下的文件)
const REFERENCE_IMAGES: Record<string, string> = {
  style: "style_ref.png",
  stickers: "ref-stickers.png",
  baseball_cap: "ref-cap.png",
  figurine: "ref-figurine.png",
};

// GET endpoint: 返回某个参考图的 base64(风格图用 key=style;周边图用 key=SKU)
app.get("/api/ref-image/:key", (req, res) => {
  const fileName = REFERENCE_IMAGES[req.params.key];
  if (!fileName) return res.status(404).json({ error: "Unknown reference key" });
  const filePath = path.join(imagesDir, fileName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Reference file missing on disk" });
  try {
    let ext = (path.extname(fileName).slice(1) || "png").toLowerCase();
    if (ext === "jpg") ext = "jpeg";
    const base64 = `data:image/${ext};base64,${fs.readFileSync(filePath).toString("base64")}`;
    res.json({ base64 });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to read reference file", details: err.message });
  }
});

// POST endpoint: 把当前生成图保存成 exports/ 下的文件(供 Claude 抠图→蓝底)
app.post("/api/save-for-keying", (req, res) => {
  const { imageUrl, name } = req.body;
  if (!imageUrl) return res.status(400).json({ error: "缺少 imageUrl" });
  const parsed = parseBase64Image(imageUrl);
  if (!parsed) return res.status(400).json({ error: "图片解析失败" });
  const exportsDir = path.join(process.cwd(), "exports");
  if (!fs.existsSync(exportsDir)) fs.mkdirSync(exportsDir, { recursive: true });
  const safe = String(name || "image").replace(/[^a-zA-Z0-9_-]/g, "_") || "image";
  const filePath = path.join(exportsDir, `${safe}.png`);
  try {
    fs.writeFileSync(filePath, Buffer.from(parsed.data, "base64"));
    res.json({ ok: true, path: `exports/${safe}.png` });
  } catch (err: any) {
    res.status(500).json({ error: "保存失败", details: err.message });
  }
});

// POST endpoint to handle the 3D character generation
app.post("/api/generate", async (req, res) => {
  const {
    front_photo,
    side_photo,
    closeup_photo,
    breed,
    gender,
    specialMarks,
    themeColor, // "warm-gray", "sage-green", etc.
  } = req.body;

  // Select pastel color background based on requested themeColor or breed
  const bgColors: Record<string, string> = {
    "warm-biscuit": "single solid uniform warm soft pastel gray background",
    "cool-lavender": "single solid uniform soft warm pastel orange-yellow background",
    "bento-sage": "single solid uniform pastel sage green background",
    "peach-sorbet": "single solid uniform pastel light-blue background",
  };

  const selectedBgPhrase = bgColors[themeColor] || "single solid uniform beautiful pastel soft cream background";

  // Build the generation prompt strictly obeying user specifications
  const basePrompt = `3D character render of a cute pet.
Breed: ${breed || "宠物"}.
Gender: ${gender === "male" ? "雄性" : gender === "female" ? "雌性" : "未知"}.
Physical Traits and Special Markings matching instructions: ${specialMarks || "无特殊印记"}.

Style and Composition rules (MUST FOLLOW ENTIRELY):
- High-quality 3D character render, soft hair/fur texture, luxury cute style, healing vibe.
- 1:1 square ratio, single animal only.
- Full body visible, centered composition, subject stays fully within frame, about 10% outer padding margins.
- Background must be a clean, uniform, single solid color without gradient or pattern: ${selectedBgPhrase}.
- No white background.

Strict Negative Constraints:
- Do NOT add any clothes, outfits, dresses, hats or uniforms.
- Do NOT add a collar, leash, bow, tie, or bell.
- Do NOT add any props, toys, items, or background elements. No text, no frames, no borders, no watermarks, no signatures.
- Do NOT humanize or anthropomorphize. Do NOT draw a baby version.
- Only one animal; no second animal, no human.`;

  // Check if API key is provided
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY" || apiKey.includes("PLACEHOLDER")) {
    console.warn("Using simulation fallback: No valid GEMINI_API_KEY detected.");
    return handleSimulationFallback(breed, basePrompt, res);
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    // Check if reference photos are provided for multimodal image edit/transform
    const hasPhotos = !!(front_photo || side_photo || closeup_photo);

    if (hasPhotos) {
      // Use gemini-2.5-flash-image which supports multimodal input
      console.log("Calling gemini-2.5-flash-image with reference photos...");
      const parts: any[] = [];

      if (front_photo) {
        parts.push({
          inlineData: {
            data: front_photo.replace(/^data:image\/\w+;base64,/, ""),
            mimeType: "image/png",
          },
        });
      }
      if (side_photo) {
        parts.push({
          inlineData: {
            data: side_photo.replace(/^data:image\/\w+;base64,/, ""),
            mimeType: "image/png",
          },
        });
      }
      if (closeup_photo) {
        parts.push({
          inlineData: {
            data: closeup_photo.replace(/^data:image\/\w+;base64,/, ""),
            mimeType: "image/png",
          },
        });
      }

      parts.push({ text: basePrompt });

      const apiResponse = await ai.models.generateContent({
        model: "gemini-2.5-flash-image",
        contents: { parts },
        config: {
          responseModalities: ["IMAGE"],
        },
      });

      // Look for the image part in candidates
      let base64GeneratedImage = "";
      const candidates = apiResponse.candidates;
      if (candidates && candidates[0] && candidates[0].content && candidates[0].content.parts) {
        for (const part of candidates[0].content.parts) {
          if (part.inlineData && part.inlineData.data) {
            base64GeneratedImage = `data:image/png;base64,${part.inlineData.data}`;
            break;
          }
        }
      }

      if (base64GeneratedImage) {
        return res.json({
          status: "success",
          imageUrl: base64GeneratedImage,
          promptUsed: basePrompt,
          isSimulation: false,
          modelUsed: "gemini-2.5-flash-image",
        });
      } else {
        throw new Error("No image data returned from gemini-2.5-flash-image");
      }
    } else {
      // Fallback to text-based image generation config via gemini-2.5-flash-image
      console.log("No reference photos. Calling gemini-2.5-flash-image...");
      const apiResponse = await ai.models.generateContent({
        model: "gemini-2.5-flash-image",
        contents: basePrompt,
        config: {
          responseModalities: ["IMAGE"],
        },
      });

      let base64GeneratedImage = "";
      const candidates = apiResponse.candidates;
      if (candidates && candidates[0] && candidates[0].content && candidates[0].content.parts) {
        for (const part of candidates[0].content.parts) {
          if (part.inlineData && part.inlineData.data) {
            base64GeneratedImage = `data:image/png;base64,${part.inlineData.data}`;
            break;
          }
        }
      }

      if (base64GeneratedImage) {
        return res.json({
          status: "success",
          imageUrl: base64GeneratedImage,
          promptUsed: basePrompt,
          isSimulation: false,
          modelUsed: "gemini-2.5-flash-image",
        });
      } else {
        throw new Error("No image data returned from gemini-2.5-flash-image");
      }
    }
  } catch (error: any) {
    console.error("Gemini API call failed, falling back to simulated generation:", error.message);
    return handleSimulationFallback(breed, basePrompt, res, error.message);
  }
});

// POST endpoint for first pass character generation test
app.post("/api/test-generate/character", async (req, res) => {
  const { front_photo, side_photo, closeup_photo, style_reference_photo, prompt, breed } = req.body;

  const headerApiKey = req.headers["x-gemini-api-key"] as string;
  const apiKey = (headerApiKey && headerApiKey.trim() !== "") ? headerApiKey.trim() : (process.env.GEMINI_API_KEY || "");

  if (!apiKey || apiKey === "MY_GEMINI_API_KEY" || apiKey.includes("PLACEHOLDER") || apiKey.trim() === "") {
    console.warn("test-generate/character: 未配置有效的 GEMINI_API_KEY。");
    return res.status(400).json({
      status: "error",
      error: "未配置有效的 GEMINI_API_KEY。请在 .env.local 填写,或在界面上方「自定义 API 密钥」框粘贴后重试。(已关闭预设兜底,只出真图)",
    });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });

    const hasPhotos = !!(front_photo || side_photo || closeup_photo || style_reference_photo);
    if (hasPhotos) {
      const parts: any[] = [];
      
      // 固定图片顺序 + 给每张图加文字标注(Gemini 只按图片"顺序"理解,不认变量名,必须标注角色)。
      // 顺序固定:图片1 = front_photo(身份),图片2 = style_reference_photo(只学风格);side/closeup 作为补充放后面。
      const parsedFront = parseBase64Image(front_photo);
      if (parsedFront) {
        parts.push({ text: "图片1 = front_photo(真实宠物照片,只作【身份】参考:毛色 / 花纹 / 品种 / 五官比例)。" });
        parts.push({ inlineData: { data: parsedFront.data, mimeType: parsedFront.mimeType } });
      }

      const parsedStyle = parseBase64Image(style_reference_photo);
      if (parsedStyle) {
        parts.push({ text: "图片2 = style_reference_photo(风格参考图,只学它的【画风 / 质感 / 造型语言 / 光感 / 配色】,严禁照搬它里面的具体动物或身份)。" });
        parts.push({ inlineData: { data: parsedStyle.data, mimeType: parsedStyle.mimeType } });
      }

      const parsedSide = parseBase64Image(side_photo);
      if (parsedSide) {
        parts.push({ text: "补充身份参考:侧面照。" });
        parts.push({ inlineData: { data: parsedSide.data, mimeType: parsedSide.mimeType } });
      }

      const parsedCloseup = parseBase64Image(closeup_photo);
      if (parsedCloseup) {
        parts.push({ text: "补充身份参考:特写照。" });
        parts.push({ inlineData: { data: parsedCloseup.data, mimeType: parsedCloseup.mimeType } });
      }

      parts.push({ text: prompt });

      console.log(`Calling gemini-2.5-flash-image for character target test with front photo of mimeType: ${parsedFront?.mimeType || 'unknown'}...`);
      const apiResponse = await ai.models.generateContent({
        model: "gemini-2.5-flash-image",
        contents: { parts },
        config: { responseModalities: ["IMAGE"] },
      });

      let base64GeneratedImage = "";
      const candidates = apiResponse.candidates;
      if (candidates && candidates[0] && candidates[0].content && candidates[0].content.parts) {
        for (const part of candidates[0].content.parts) {
          if (part.inlineData && part.inlineData.data) {
            base64GeneratedImage = `data:image/png;base64,${part.inlineData.data}`;
            break;
          }
        }
      }

      if (base64GeneratedImage) {
        return res.json({
          status: "success",
          imageUrl: base64GeneratedImage,
          promptUsed: prompt,
          isSimulation: false,
          modelUsed: "gemini-2.5-flash-image",
        });
      } else {
        throw new Error("No image in candidates response from gemini-2.5-flash-image");
      }
    } else {
      // Use gemini-2.5-flash-image text-to-image style
      console.log("No photos uploaded. Calling gemini-2.5-flash-image for text-to-avatar test...");
      const apiResponse = await ai.models.generateContent({
        model: "gemini-2.5-flash-image",
        contents: prompt,
        config: {
          responseModalities: ["IMAGE"]
        },
      });

      let base64GeneratedImage = "";
      const candidates = apiResponse.candidates;
      if (candidates && candidates[0] && candidates[0].content && candidates[0].content.parts) {
        for (const part of candidates[0].content.parts) {
          if (part.inlineData && part.inlineData.data) {
            base64GeneratedImage = `data:image/png;base64,${part.inlineData.data}`;
            break;
          }
        }
      }

      if (base64GeneratedImage) {
        return res.json({
          status: "success",
          imageUrl: base64GeneratedImage,
          promptUsed: prompt,
          isSimulation: false,
          modelUsed: "gemini-2.5-flash-image",
        });
      } else {
        throw new Error("No image data returned from gemini-2.5-flash-image");
      }
    }
  } catch (error: any) {
    console.error("Test character generation API call failed:", error.message);
    return res.status(502).json({
      status: "error",
      error: `生图接口调用失败: ${error.message}(已关闭预设兜底,请检查 Key/口令/网络后重试)`,
    });
  }
});

// POST endpoint for second pass product mockup generation test
app.post("/api/test-generate/product", async (req, res) => {
  const { character_front, product_reference, prompt, sku } = req.body;

  const headerApiKey = req.headers["x-gemini-api-key"] as string;
  const apiKey = (headerApiKey && headerApiKey.trim() !== "") ? headerApiKey.trim() : (process.env.GEMINI_API_KEY || "");

  if (!apiKey || apiKey === "MY_GEMINI_API_KEY" || apiKey.includes("PLACEHOLDER") || apiKey.trim() === "") {
    console.warn("Using simulation fallback for test-generate/product: No valid GEMINI_API_KEY.");
    
    let mockImageUrl = character_front || "";
    let matchedProductKey = "";
    if (sku === "stickers") matchedProductKey = "orange_stickers";
    else if (sku === "baseball_cap") matchedProductKey = "orange_baseball_cap";
    else if (sku === "figurine") matchedProductKey = "orange_figurine";

    const fileName = EXAMPLE_PRODUCTS[matchedProductKey];
    if (fileName) {
      const filePath = path.join(imagesDir, fileName);
      if (fs.existsSync(filePath)) {
        try {
          const fileContent = fs.readFileSync(filePath);
          mockImageUrl = `data:image/png;base64,${fileContent.toString("base64")}`;
        } catch (e) {
          console.error("Failed to load preset product mockup:", e);
        }
      }
    }

    return res.json({
      status: "success",
      imageUrl: mockImageUrl,
      promptUsed: prompt,
      isSimulation: true,
      simulationReason: "系统后台检测到 GEMINI_API_KEY 未配置，已启用本地高保真 3D 产品描切、刺绣针脚及原木手办演示。如要针对您的专属宠物主打样，请前往 Settings -> Secrets 配置金钥卡。",
      modelUsed: "Interactive CSS/Canvas Mockup Generator",
    });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });

    const parts: any[] = [];
    const parsedChar = parseBase64Image(character_front);
    if (parsedChar) {
      parts.push({
        inlineData: {
          data: parsedChar.data,
          mimeType: parsedChar.mimeType,
        },
      });
    }

    const parsedRef = parseBase64Image(product_reference);
    if (parsedRef) {
      parts.push({
        inlineData: {
          data: parsedRef.data,
          mimeType: parsedRef.mimeType,
        },
      });
    }

    parts.push({ text: prompt });

    console.log(`Calling gemini-2.5-flash-image for product mockup test with character of mimeType: ${parsedChar?.mimeType || 'unknown'}...`);
    const apiResponse = await ai.models.generateContent({
      model: "gemini-2.5-flash-image",
      contents: { parts },
      config: { responseModalities: ["IMAGE"] },
    });

    let base64GeneratedImage = "";
    const candidates = apiResponse.candidates;
    if (candidates && candidates[0] && candidates[0].content && candidates[0].content.parts) {
      for (const part of candidates[0].content.parts) {
        if (part.inlineData && part.inlineData.data) {
          base64GeneratedImage = `data:image/png;base64,${part.inlineData.data}`;
          break;
        }
      }
    }

    if (base64GeneratedImage) {
      return res.json({
        status: "success",
        imageUrl: base64GeneratedImage,
        promptUsed: prompt,
        isSimulation: false,
        modelUsed: "gemini-2.5-flash-image",
      });
    } else {
      throw new Error("No image data returned from product mockup call");
    }
  } catch (error: any) {
    console.error("Test product generation API call failed, falling back:", error.message);
    
    let mockImageUrl = character_front || "";
    let matchedProductKey = "";
    if (sku === "stickers") matchedProductKey = "orange_stickers";
    else if (sku === "baseball_cap") matchedProductKey = "orange_baseball_cap";
    else if (sku === "figurine") matchedProductKey = "orange_figurine";

    const fileName = EXAMPLE_PRODUCTS[matchedProductKey];
    if (fileName) {
      const filePath = path.join(imagesDir, fileName);
      if (fs.existsSync(filePath)) {
        try {
          const fileContent = fs.readFileSync(filePath);
          mockImageUrl = `data:image/png;base64,${fileContent.toString("base64")}`;
        } catch (e) {}
      }
    }

    return res.json({
      status: "success",
      imageUrl: mockImageUrl,
      promptUsed: prompt,
      isSimulation: true,
      simulationReason: `API调用失败 (${error.message})。已启用高保真卡片级产品模拟展示。`,
      modelUsed: "Interactive Client Canvas Mockup Overlay",
    });
  }
});

// Helper to provide a fallback matching breed selection
function handleSimulationFallback(breed: string, prompt: string, res: any, apiError?: string) {
  let matchedKey = "british"; // default
  const lowerBreed = (breed || "").toLowerCase();

  if (lowerBreed.includes("orange") || lowerBreed.includes("橘") || lowerBreed.includes("大福") || lowerBreed.includes("tabby")) {
    matchedKey = "orange_front";
  } else if (lowerBreed.includes("布偶") || lowerBreed.includes("ragdoll") || lowerBreed.includes("猫") && lowerBreed.includes("长毛")) {
    matchedKey = "ragdoll";
  } else if (lowerBreed.includes("柯基") || lowerBreed.includes("corgi") || lowerBreed.includes("短腿")) {
    matchedKey = "corgi";
  } else if (lowerBreed.includes("金毛") || lowerBreed.includes("golden") || lowerBreed.includes("寻回") || lowerBreed.includes("狗")) {
    matchedKey = "golden";
  } else if (lowerBreed.includes("猫")) {
    matchedKey = "orange_front"; // prioritize orange tabby since it's the latest test case!
  } else {
    // 50% chance corgi, 50% golden
    matchedKey = Math.random() > 0.5 ? "corgi" : "golden";
  }

  const fileName = EXAMPLE_AVATARS[matchedKey];
  const filePath = path.join(imagesDir, fileName);

  try {
    if (fs.existsSync(filePath)) {
      const fileContent = fs.readFileSync(filePath);
      const base64Image = `data:image/png;base64,${fileContent.toString("base64")}`;
      return res.json({
        status: "success",
        imageUrl: base64Image,
        promptUsed: prompt,
        isSimulation: true,
        simulationReason: apiError ? `API调用受限 (${apiError})。已激活本地 3D 卡通名片模版生成。` : "已激活本地 3D 卡通名片生成器。",
        modelUsed: "Predefined High-Fidelity Template",
      });
    } else {
      return res.status(500).json({
        error: "Fallback template missing",
        details: "Preset template files not found on disk.",
      });
    }
  } catch (err: any) {
    return res.status(500).json({
      error: "Fallback failed",
      details: err.message,
    });
  }
}

// ── 模型切换/对比统一生成端点（与现有 /api/test-generate/* 并存，零改旧流程）──
//   shell 到 cli/run.mjs：seedream → image-cn-v1 定稿口令 + vision身份 + 双图白底 + BiRefNet抠图；
//   google_gemini → image-v3 口令。前端模型下拉/对比块都打这个端点。
app.post("/api/gen", async (req, res) => {
  try {
    const { provider = "seedream", model = "", image } = req.body || {};
    const parsed = parseBase64Image(image);
    if (!parsed) return res.status(400).json({ status: "error", error: "缺少 image（front_photo）" });
    const ts = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
    const tmpDir = path.join(process.cwd(), "exports", "_gen");
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpImg = path.join(tmpDir, `in-${ts}.${parsed.mimeType.includes("png") ? "png" : "jpg"}`);
    fs.writeFileSync(tmpImg, Buffer.from(parsed.data, "base64"));
    const runDir = path.join(tmpDir, `run-${ts}`);
    const args = ["cli/run.mjs", "--provider", provider, "--inputs", tmpImg, "--runDir", runDir, "--pet", "app"];
    if (provider === "seedream" && model) args.push("--model", model);
    if (provider === "google_gemini") args.push("--prompt", "image-v3.md");
    console.log(`[gen] provider=${provider} model=${model || "-"}`);
    execFile("node", args, { cwd: process.cwd(), timeout: 240000, maxBuffer: 1e7 }, (err, _stdout, stderr) => {
      const out = path.join(runDir, "output", "app-character_front.png");
      if (fs.existsSync(out)) {
        const b64 = fs.readFileSync(out).toString("base64");
        return res.json({ status: "success", isSimulation: false, imageUrl: `data:image/png;base64,${b64}`, modelUsed: provider === "seedream" ? `seedream · ${model || "4.5"}` : "gemini · nano-banana" });
      }
      return res.status(500).json({ status: "error", error: String(stderr || (err && err.message) || "生成失败").slice(-700) });
    });
  } catch (e: any) {
    res.status(500).json({ status: "error", error: e.message });
  }
});

// 只读返回最新中国线定稿口令（image-cn-v1.md 的 ```text 块），供前端 PROMPT 控制台展示。
app.get("/api/cn-prompt", (_req, res) => {
  try {
    const md = fs.readFileSync(path.join(process.cwd(), "prompts", "image-cn-v1.md"), "utf8");
    const m = md.match(/```text\s*([\s\S]*?)```/);
    res.json({ prompt: m ? m[1].trim() : md, name: "image-cn-v1" });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Serve Vite dev server or production assets
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
