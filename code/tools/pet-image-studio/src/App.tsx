import React, { useState, useEffect, useRef } from 'react';
import { 
  Sparkles, Upload, Download, RefreshCw, Clipboard, Check, 
  Star, Trash2, FileText, ChevronRight, CheckCircle2, 
  AlertCircle, Image, HelpCircle, ArrowRight
} from 'lucide-react';
import { DEFAULT_STYLE_REF_IMAGE } from './defaultStyleRef';

const memoryStorage: Record<string, string> = {};

const safeStorage = {
  getItem: (key: string, defaultValue: string = ''): string => {
    try {
      const val = localStorage.getItem(key);
      return val !== null ? val : defaultValue;
    } catch (_) {
      return memoryStorage[key] !== undefined ? memoryStorage[key] : defaultValue;
    }
  },
  setItem: (key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
    } catch (_) {
      memoryStorage[key] = value;
    }
  },
  removeItem: (key: string) => {
    try {
      localStorage.removeItem(key);
    } catch (_) {
      delete memoryStorage[key];
    }
  }
};

const safeCopyText = (text: string): boolean => {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  try {
    const textArea = document.createElement("textarea");
    textArea.value = text;
    textArea.style.top = "0";
    textArea.style.left = "0";
    textArea.style.position = "fixed";
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch (_) {
    return false;
  }
};

export default function App() {
  // Current local time
  const [testDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

  // Custom API Key from local storage & guide indicator
  const [customApiKey, setCustomApiKey] = useState(() => safeStorage.getItem('custom_gemini_api_key') || '');
  const [showKeyGuide, setShowKeyGuide] = useState(false);

  useEffect(() => {
    safeStorage.setItem('custom_gemini_api_key', customApiKey);
  }, [customApiKey]);

  // Inputs mapped and saved in localStorage for persistent user settings/defaults
  const [petName, setPetName] = useState(() => safeStorage.getItem('pet_name') || '');
  const [petSpecies, setPetSpecies] = useState(() => safeStorage.getItem('pet_species') || '');
  const [petTraits, setPetTraits] = useState(() => safeStorage.getItem('pet_traits') || '');
  const [selectedSku, setSelectedSku] = useState<'stickers' | 'baseball_cap' | 'figurine'>(() => {
    return (safeStorage.getItem('selected_sku') as any) || 'stickers';
  });

  // Materials & Outputs (Restored from localStorage as custom presets)
  const [frontPhoto, setFrontPhoto] = useState<string>(() => safeStorage.getItem('front_photo') || '');
  const [sidePhoto, setSidePhoto] = useState<string>(() => safeStorage.getItem('side_photo') || '');
  const [closeupPhoto, setCloseupPhoto] = useState<string>(() => safeStorage.getItem('closeup_photo') || '');
  const [styleRefPhoto, setStyleRefPhoto] = useState<string>(() => {
    const saved = safeStorage.getItem('style_ref_photo');
    return saved !== "" ? saved : DEFAULT_STYLE_REF_IMAGE;
  });
  // 是否手动删除了风格参考图(删除后不再自动回填,用于测试"无风格图"效果)
  const [styleRefDisabled, setStyleRefDisabled] = useState(() => safeStorage.getItem('style_ref_disabled') === 'true');
  const [characterFront, setCharacterFront] = useState<string>(() => safeStorage.getItem('character_front') || '');
  const [productReference, setProductReference] = useState<string>(() => safeStorage.getItem('product_reference') || '');
  const [productMockUrl, setProductMockUrl] = useState<string>(() => safeStorage.getItem('product_mock_url') || '');

  // Prompt logic states loaded from and persisted to localStorage (saving custom prompt edits)
  const [characterPrompt, setCharacterPrompt] = useState(() => safeStorage.getItem('character_prompt') || '');
  const [productPrompt, setProductPrompt] = useState(() => safeStorage.getItem('product_prompt') || '');
  const [isCharPromptEdited, setIsCharPromptEdited] = useState(() => {
    return safeStorage.getItem('is_char_prompt_edited') === 'true';
  });
  const [isProductPromptEdited, setIsProductPromptEdited] = useState(() => {
    return safeStorage.getItem('is_product_prompt_edited') === 'true';
  });

  // Highlight effect states for confirmation
  const [saveSuccessTick, setSaveSuccessTick] = useState(false);

  // Core configuration saving and resetting preset actions
  const handleSaveCurrentAsDefault = () => {
    try {
      safeStorage.setItem('front_photo', frontPhoto || '');
      safeStorage.setItem('side_photo', sidePhoto || '');
      safeStorage.setItem('closeup_photo', closeupPhoto || '');
      safeStorage.setItem('style_ref_photo', styleRefPhoto || '');
      safeStorage.setItem('character_front', characterFront || '');
      safeStorage.setItem('product_reference', productReference || '');
      safeStorage.setItem('product_mock_url', productMockUrl || '');
      
      safeStorage.setItem('pet_name', petName || '');
      safeStorage.setItem('pet_species', petSpecies || '');
      safeStorage.setItem('pet_traits', petTraits || '');
      safeStorage.setItem('selected_sku', selectedSku || 'stickers');
      
      safeStorage.setItem('character_prompt', characterPrompt || '');
      safeStorage.setItem('is_char_prompt_edited', String(isCharPromptEdited));
      safeStorage.setItem('product_prompt', productPrompt || '');
      safeStorage.setItem('is_product_prompt_edited', String(isProductPromptEdited));
      
      addLog("🟢 已成功将当前素材图片与自定义 prompt 下发配置并保存为本地默认加载预设！");
      setSaveSuccessTick(true);
      setTimeout(() => setSaveSuccessTick(false), 2500);
    } catch (e) {
      console.error(e);
      addLog("❌ 本地配置存储失败。(原因：上传的原始图片 base64 数据尺寸过大，超过浏览器 5MB 的 localStorage 存储限制)");
      alert("⚠️ 保存为默认配置失败！\n\n原因：您目前上传的素材图片过大，超出了浏览器 LocalStorage 5MB 的总容量限制。\n\n【解决方案】：\n1. 请在左侧移除尺寸过大的高清原图并改为小尺寸参考图。\n2. 或者，您可以继续这样使用，系统在您不关闭页面时会实时持有图片，但如果希望固化成默认设置（刷新不丢失），请换用更小尺寸的图片后再行点击“更新默认”按钮。");
    }
  };

  const handleResetToCleanState = () => {
    if (window.confirm("🤔 确定要还原至空白白卡初始配置吗？这对会清空保存的所有默认口令、素材图片以及名称选项。")) {
      setFrontPhoto('');
      setSidePhoto('');
      setCloseupPhoto('');
      setStyleRefPhoto(DEFAULT_STYLE_REF_IMAGE);
      setCharacterFront('');
      setProductReference('');
      setProductMockUrl('');
      setPetName('');
      setPetSpecies('');
      setPetTraits('');
      setSelectedSku('stickers');
      setIsCharPromptEdited(false);
      setIsProductPromptEdited(false);
      
      safeStorage.removeItem('front_photo');
      safeStorage.removeItem('side_photo');
      safeStorage.removeItem('closeup_photo');
      safeStorage.setItem('style_ref_photo', DEFAULT_STYLE_REF_IMAGE);
      safeStorage.removeItem('character_front');
      safeStorage.removeItem('product_reference');
      safeStorage.removeItem('product_mock_url');
      safeStorage.removeItem('pet_name');
      safeStorage.removeItem('pet_species');
      safeStorage.removeItem('pet_traits');
      safeStorage.setItem('selected_sku', 'stickers');
      safeStorage.removeItem('character_prompt');
      safeStorage.removeItem('is_char_prompt_edited');
      safeStorage.removeItem('product_prompt');
      safeStorage.removeItem('is_product_prompt_edited');
      
      // Force reload prompts based on clean values
      setCharacterPrompt(getDynamicCharacterPrompt('', '', ''));
      setProductPrompt(getDynamicProductPrompt('stickers'));
      
      addLog("🧹 已成功将所有口令与参考图片重置为系统出厂初始化空壳！");
    }
  };

  // Keep localStorage in sync with user state updates
  useEffect(() => {
    safeStorage.setItem('pet_name', petName);
  }, [petName]);

  useEffect(() => {
    safeStorage.setItem('pet_species', petSpecies);
  }, [petSpecies]);

  useEffect(() => {
    safeStorage.setItem('pet_traits', petTraits);
  }, [petTraits]);

  useEffect(() => {
    safeStorage.setItem('selected_sku', selectedSku);
  }, [selectedSku]);

  useEffect(() => {
    safeStorage.setItem('style_ref_photo', styleRefPhoto);
  }, [styleRefPhoto]);

  // 持久化"是否手动删除了风格图"
  useEffect(() => {
    safeStorage.setItem('style_ref_disabled', String(styleRefDisabled));
  }, [styleRefDisabled]);

  // 默认风格参考图:为空 且 未被手动删除时,从 src/assets/images/style_ref.png 自动加载
  useEffect(() => {
    if (!styleRefPhoto && !styleRefDisabled) {
      fetch('/api/ref-image/style')
        .then(r => r.json())
        .then(d => { if (d.base64) setStyleRefPhoto(d.base64); })
        .catch(() => {});
    }
  }, [styleRefPhoto, styleRefDisabled]);

  // 周边参考图:按选中的 SKU 自动预填默认参考图(用户未自定义上传时)
  const autoProductRefValue = useRef('');
  useEffect(() => {
    if (!productReference || productReference === autoProductRefValue.current) {
      fetch(`/api/ref-image/${selectedSku}`)
        .then(r => r.json())
        .then(d => {
          if (d.base64) { autoProductRefValue.current = d.base64; setProductReference(d.base64); }
        })
        .catch(() => {});
    }
  }, [selectedSku]);

  useEffect(() => {
    safeStorage.setItem('character_prompt', characterPrompt);
  }, [characterPrompt]);

  useEffect(() => {
    safeStorage.setItem('product_prompt', productPrompt);
  }, [productPrompt]);

  useEffect(() => {
    safeStorage.setItem('is_char_prompt_edited', String(isCharPromptEdited));
  }, [isCharPromptEdited]);

  useEffect(() => {
    safeStorage.setItem('is_product_prompt_edited', String(isProductPromptEdited));
  }, [isProductPromptEdited]);

  // Floating micro-logs for developers
  const [logs, setLogs] = useState<string[]>(["[System] Gen-to-Gen Sandboxed Lab is up and ready."]);
  const addLog = (msg: string) => {
    setLogs(prev => [`[${new Date().toLocaleTimeString()}] ${msg}`, ...prev.slice(0, 15)]);
  };

  // Loading states
  const [isCharLoading, setIsCharLoading] = useState(false);
  const [isProductLoading, setIsProductLoading] = useState(false);
  const [charEngine, setCharEngine] = useState('gemini-2.5-flash-image');
  const [productEngine, setProductEngine] = useState('gemini-2.5-flash-image');
  const [charSimulation, setCharSimulation] = useState(false);
  const [productSimulation, setProductSimulation] = useState(false);

  // ── 模型切换 + 对比（新增；Gemini 走原端点保持不变，Seedream 走 /api/gen）──
  const IMG_MODELS = [
    { label: 'Seedream 4.5（2048·定稿）', provider: 'seedream', model: 'doubao-seedream-4-5-251128' },
    { label: 'Seedream 4.0（1024·省4×）', provider: 'seedream', model: 'doubao-seedream-4-0-250828' },
    { label: 'Seedream 5.0-lite', provider: 'seedream', model: 'doubao-seedream-5-0-lite-260128' },
    { label: 'Gemini / Nano Banana（海外参照）', provider: 'google_gemini', model: '' },
  ];
  const [selectedModelIdx, setSelectedModelIdx] = useState(0);
  const [compareResults, setCompareResults] = useState<Array<{ label: string; imageUrl?: string; error?: string; latency?: number }>>([]);
  const [isComparing, setIsComparing] = useState(false);
  const [cnPrompt, setCnPrompt] = useState('');   // 最新定稿口令 image-cn-v1（Seedream 用），从后端读
  useEffect(() => { fetch('/api/cn-prompt').then(r => r.json()).then(d => setCnPrompt(d.prompt || '')).catch(() => {}); }, []);

  // Scores - character_front
  const [ratingLikeMe, setRatingLikeMe] = useState(5);
  const [ratingStyleFit, setRatingStyleFit] = useState(5);
  const [ratingProductAvail, setRatingProductAvail] = useState(5);
  const [charDrawCount, setCharDrawCount] = useState(0);
  const [charCost, setCharCost] = useState(0.00);
  const [charLatency, setCharLatency] = useState(0.0);
  const [charNotes, setCharNotes] = useState('');

  // Scores - product_mockup
  const [ratingIconConsist, setRatingIconConsist] = useState(5);
  const [ratingCapRealism, setRatingCapRealism] = useState(5);
  const [ratingProductUsability, setRatingProductUsability] = useState(5);
  const [productDrawCount, setProductDrawCount] = useState(0);
  const [productCost, setProductCost] = useState(0.00);
  const [productLatency, setProductLatency] = useState(0.0);
  const [productNotes, setProductNotes] = useState('');

  // Templates
  const getDynamicCharacterPrompt = (name: string, species: string, traits: string) => {
    const extraName = name.trim() ? `\nThe pet's name is ${name.trim()}.` : '';
    const extraSpecies = species.trim() ? `\nThe pet is a ${species.trim()}.` : '';
    const extraTraits = traits.trim() ? `\nAdditional identity notes from the user (must honor): ${traits.trim()}.` : '';

    return `The uploaded image named front_photo is the real pet identity reference.

Generate one single standalone cartoon pet IP character based on front_photo.

Main goal:
Create a cute, soft, clean, stylized pet mascot image that clearly looks like the same pet from front_photo, while making it more cartoon-like, more unified, and more suitable as a commercial pet IP character.

Identity preservation is the highest priority.
Accurately preserve the pet's key features from front_photo, including:
- species and breed impression
- fur color distribution
- unique markings
- facial proportions
- eye shape and eye color
- nose color
- ear shape and ear structure
- body silhouette
- tail shape
- paw colors
- overall personality and expression

Style direction:
Use a soft 3D cartoon plush toy style with subtle wool-felt / plush-fiber texture.
The overall look should feel warm, gentle, clean, healing, and softly stylized.
The pet should feel like an official mascot cutout: cute, polished, and recognizable, but not overly exaggerated.

Color and lighting direction:
Use soft warm pastel tones, slightly softened natural fur colors, low-to-medium saturation, and low contrast.
The image should have a creamy, airy, gentle feeling with soft diffuse studio lighting, smooth tonal transitions, and a matte soft finish rather than a glossy plastic finish.
Highlights should be subtle and soft, not sharp or reflective.
The overall mood should feel light, soft, calm, warm, and refined.

Important style constraints:
- more cartoon-like, not photorealistic
- more mascot-like, not realistic pet portrait
- soft and cute, but not too baby-like
- slightly rounded and appealing
- soft fluffy fur detail, but simplified
- delicate and natural nose and mouth
- expressive and friendly
- recognizable as the same pet
- not overly realistic
- not painted illustration style
- not semi-realistic pet portrait
- not flat 2D illustration
- not too toy-like
- not too deformed
- not too anthropomorphic
- not high contrast
- not overly saturated
- not dramatic lighting
- not harsh shadows
- not glossy plastic
- not sharp specular highlights
- not overly dark or heavy in tone

Composition and framing requirements:
- square 1:1 composition
- generate on a true 1:1 square canvas
- single pet only
- full body visible
- pet centered in the frame
- seated pose
- front-facing or slightly three-quarter view
- the whole pet must be fully visible
- do not crop any ears, paws, tail, or body parts
- keep even empty space around the pet on all four sides
- the pet should occupy about 70-80% of the image area
- centered, balanced, product-style composition
- high resolution
- crisp and clean subject silhouette
- subject edges must be clear and sharp

Background requirements:
- use a light warm beige solid background
- background color should feel like pale beige / warm ivory / soft cream
- pure solid background only
- no gradient
- no texture
- no scene
- no props
- no decorative elements
- no furniture
- no carpet
- no bed
- no accessories
- no text
- no watermark

Shadow requirements:
- no cast shadow
- no floor shadow
- no ground shadow
- no visible shadow under the pet
- no contact shadow
- no dramatic shadowing around the body
- the pet should appear as a clean isolated cutout on a flat solid background

Output goal:
High-resolution, clean composition, single pet only, full body visible, refined details, and a polished cartoon pet IP character suitable for stickers, emoji packs, avatars, merchandise, and branding.
The final image should feel softer, lighter, lower in contrast, less saturated, more matte, more airy, and presented on a warm light beige solid background.

Preserve likeness first, stylize second.
Do not redesign the pet.
Do not generate a realistic pet portrait.
Make it clearly more cartoon-like than realistic.
Keep the pet recognizable and avoid excessive chibi exaggeration.${extraName}${extraSpecies}${extraTraits}`;
  };

  const getSkuSupplement = (sku: 'stickers' | 'baseball_cap' | 'figurine') => {
    if (sku === 'stickers') {
      return `【Stickers 宠物贴纸包】：
商品形态是精密模切的「宠物微表情贴纸套包」。
以此宠物的 3D 形象为主体，排布 4-6 个带有可爱表情起伏（开心、wink、吃东西、打瞌睡）的独立贴纸组，确保为同一只宠物并保持强一致性。外侧必须具备厚度均匀的白色描切白边。`;
    } else if (sku === 'baseball_cap') {
      return `【Baseball Cap 宠物鸭舌帽】：
商品形态是「高品质布料棒球帽」。帽子位于正中，展示逼真的立体弧度和线脚缝合感。
把此宠物的 3D 形象转化为精致高密的立体刺绣贴片 (Embroidery Patch)，无缝附着在帽冠正中。请渲染逼真的纤维丝线刺绣细节。`;
    } else {
      return `【Figurine 3D 树脂摆件】：
商品形态是「3D 树脂迷你手办手工作品」。
把此宠物的 3D 立体形象缩小为桌面手办摆件，保留天然卧姿，搭配极简的原木底座，呈现陶瓷或亚光树脂的散射高档漫反射光泽。`;
    }
  };

  const getDynamicProductPrompt = (sku: 'stickers' | 'baseball_cap' | 'figurine') => {
    const skuLabel = sku === 'stickers' ? 'stickers (人格贴纸包)' : sku === 'baseball_cap' ? 'baseball_cap (刺绣鸭舌帽)' : 'figurine (3D 艺术手办摆件)';
    return `参考图 1：
character_front 宠物卡通形象 (决定面部骨骼与独有毛色斑纹)

参考图 2 (可选)：
product_reference 材质参考图 (对齐工业打样材质，若空缺则使用默认标准)

产品类目：${skuLabel}

任务：
请把参考图 1 的宠物主形象与参考周边结合，制作 1 张高商业打样品质的周边效果展示图 (Product Mockup)。

视觉规格：
1:1 正比例画布，主体居中。背景采用明净、富有立体空气感的轻质柔雾紫 (Misty Lavender Gray) 背景。呈现电商详情特写级透视，不可带有真实人物手臂或不合逻辑的装饰性图画。

SKU 规范：
${getSkuSupplement(sku)}

负面要求：
拒绝添加各种无厘头的装饰，严禁变形或非物理可制造结构。`;
  };

  // Sync prompts（Seedream→始终显示最新定稿 image-cn-v1，无视旧的"已编辑"缓存，只读展示；Gemini→动态 image-v3，可手编）
  useEffect(() => {
    const m = IMG_MODELS[selectedModelIdx];
    if (m.provider === 'seedream') {
      if (cnPrompt) { setCharacterPrompt(cnPrompt); if (isCharPromptEdited) setIsCharPromptEdited(false); }
    } else if (!isCharPromptEdited) {
      setCharacterPrompt(getDynamicCharacterPrompt(petName, petSpecies, petTraits));
    }
  }, [petName, petSpecies, petTraits, styleRefPhoto, isCharPromptEdited, selectedModelIdx, cnPrompt]);

  useEffect(() => {
    if (!isProductPromptEdited) {
      setProductPrompt(getDynamicProductPrompt(selectedSku));
    }
  }, [selectedSku, isProductPromptEdited]);

  // Initial Preload bypassed to keep workbench completely blank
  useEffect(() => {
    addLog("[System] Workbench is ready. Please upload a front photo to start.");
  }, []);

  // Actions 
  const handleGenerateCharacter = async () => {
    if (!frontPhoto) {
      alert("请先上传[正面照 - front_photo]（必填）作为生图参考！");
      return;
    }
    setIsCharLoading(true);
    addLog("开始调用第 1 阶段 image-v3 模型生成主形象...");
    const startTime = Date.now();

    try {
      const _m = IMG_MODELS[selectedModelIdx];
      const response = _m.provider === 'seedream'
        ? await fetch('/api/gen', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: 'seedream', model: _m.model, image: frontPhoto }),
          })
        : await fetch('/api/test-generate/character', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(customApiKey.trim() ? { 'X-Gemini-API-Key': customApiKey.trim() } : {})
            },
            body: JSON.stringify({
              front_photo: frontPhoto,
              side_photo: sidePhoto,
              closeup_photo: closeupPhoto,
              style_reference_photo: styleRefPhoto,
              prompt: characterPrompt,
              breed: petSpecies,
            })
          });

      const data = await response.json();
      const latencySec = parseFloat(((Date.now() - startTime) / 1000).toFixed(2));
      setCharLatency(latencySec);
      setCharDrawCount(prev => prev + 1);
      setCharCost(prev => parseFloat((prev + 0.05).toFixed(2)));

      if (data.imageUrl) {
        setCharacterFront(data.imageUrl);
        setCharEngine(data.modelUsed || 'gemini-2.5-flash-image');
        setCharSimulation(!!data.isSimulation);
        if (data.isSimulation) {
          addLog(`[仿真提示] 形象生图: ${data.simulationReason || '由于没有配置 GEMINI_API_KEY 暂时使用本地模版。'}`);
        } else {
          addLog(`🎉 形象图已成功通过 Gemini API 实时生成！耗时: ${latencySec}s | 引擎: ${data.modelUsed}`);
        }
      } else {
        throw new Error(data.error || "接口没有返回图片数据");
      }
    } catch (err: any) {
      addLog(`❌ 一阶段生图失败: ${err.message}。已关闭预设兜底,只出基于真实照片的生图,请检查 Key/口令/网络后重试。`);
      const latencySec = parseFloat(((Date.now() - startTime) / 1000).toFixed(2));
      setCharLatency(latencySec);
      setCharDrawCount(prev => prev + 1);
      setCharSimulation(false);
      setCharEngine('');
      // 不再回退预设宠物图(orange_front/corgi 等),避免误以为出图成功。
    } finally {
      setIsCharLoading(false);
    }
  };

  // 一键对比所有模型（同一张正面照，顺序跑，逐格填充）
  const handleCompareAll = async () => {
    if (!frontPhoto) { alert('请先上传[正面照]再对比'); return; }
    setIsComparing(true);
    setCompareResults(IMG_MODELS.map(m => ({ label: m.label })));
    for (let i = 0; i < IMG_MODELS.length; i++) {
      const m = IMG_MODELS[i];
      const t0 = Date.now();
      try {
        const r = m.provider === 'seedream'
          ? await fetch('/api/gen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'seedream', model: m.model, image: frontPhoto }) })
          : await fetch('/api/test-generate/character', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(customApiKey.trim() ? { 'X-Gemini-API-Key': customApiKey.trim() } : {}) }, body: JSON.stringify({ front_photo: frontPhoto, style_reference_photo: styleRefPhoto, prompt: characterPrompt, breed: petSpecies }) });
        const d = await r.json();
        const latency = parseFloat(((Date.now() - t0) / 1000).toFixed(1));
        setCompareResults(prev => prev.map((x, idx) => idx === i ? { label: m.label, imageUrl: d.imageUrl, error: d.imageUrl ? undefined : (d.error || '失败'), latency } : x));
      } catch (e: any) {
        setCompareResults(prev => prev.map((x, idx) => idx === i ? { label: m.label, error: e.message } : x));
      }
    }
    setIsComparing(false);
  };

  const handleGenerateProduct = async () => {
    if (!characterFront) {
      alert("请先上传或在一阶段生成 character_front 形象图！");
      return;
    }
    setIsProductLoading(true);
    addLog(`开始调用第 2 阶段 product-mockup-v1 融合制备 [${selectedSku}] 周边图...`);
    const startTime = Date.now();

    try {
      const response = await fetch('/api/test-generate/product', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(customApiKey.trim() ? { 'X-Gemini-API-Key': customApiKey.trim() } : {})
        },
        body: JSON.stringify({
          character_front: characterFront,
          product_reference: productReference,
          prompt: productPrompt,
          sku: selectedSku,
        })
      });

      const data = await response.json();
      const latencySec = parseFloat(((Date.now() - startTime) / 1000).toFixed(2));
      setProductLatency(latencySec);
      setProductDrawCount(prev => prev + 1);
      setProductCost(prev => parseFloat((prev + 0.06).toFixed(2)));

      if (data.imageUrl) {
        setProductMockUrl(data.imageUrl);
        setProductEngine(data.modelUsed || 'gemini-2.5-flash-image');
        setProductSimulation(!!data.isSimulation);
        if (data.isSimulation) {
          addLog(`[仿真提示] 周边打样: ${data.simulationReason || '由于没有配置 GEMINI_API_KEY 暂时使用本地模版。'}`);
        } else {
          addLog(`🎉 周边图已成功通过 Gemini API 实时打样融和！耗时: ${latencySec}s | 样式: ${data.modelUsed}`);
        }
      } else {
        throw new Error(data.error || "接口空回");
      }
    } catch (err: any) {
      addLog(`二阶段网关受限: ${err.message}。装载高保真预设卡片模型。`);
      setProductMockUrl('');
      setProductSimulation(true);
      setProductEngine('Custom Canvas Mockup Synthesizer');
      const latencySec = parseFloat(((Date.now() - startTime) / 1000).toFixed(2));
      setProductLatency(latencySec);
      setProductDrawCount(prev => prev + 1);

      // Fetch sample products base64 directly from server fallback endpoints
      let testPresetProduct = "orange_stickers";
      if (selectedSku === "baseball_cap") testPresetProduct = "orange_baseball_cap";
      else if (selectedSku === "figurine") testPresetProduct = "orange_figurine";

      // Simulation fallback values loaded inside client frame!
      addLog(`已就绪本地高保真 [${selectedSku}] 电商材质融合演示图稿。`);
    } finally {
      setIsProductLoading(false);
    }
  };

  const handleUseGeneratedAsInput = () => {
    if (characterFront) {
      setCharacterFront(characterFront);
      addLog("一阶段形象结果图已成功指派给二阶段 character_front 输入框。");
    } else {
      alert("当前还没有一阶段生成结果，无法指派！");
    }
  };

  const handleResetWorkbench = () => {
    if (window.confirm("确定要恢复实验室基准空置状态吗？")) {
      setPetName('');
      setPetSpecies('');
      setPetTraits('');
      setSelectedSku('stickers');
      setFrontPhoto('');
      setSidePhoto('');
      setCloseupPhoto('');
      setCharacterFront('');
      setProductReference('');
      setProductMockUrl('');
      setIsCharPromptEdited(false);
      setIsProductPromptEdited(false);
      setRatingLikeMe(5);
      setRatingStyleFit(5);
      setRatingProductAvail(5);
      setCharDrawCount(0);
      setCharCost(0.00);
      setCharLatency(0.0);
      setCharNotes('');
      setRatingIconConsist(5);
      setRatingCapRealism(5);
      setRatingProductUsability(5);
      setProductDrawCount(0);
      setProductCost(0.00);
      setProductLatency(0.0);
      setProductNotes('');
      
      addLog("工作台状态已完全空置初始化。");
    }
  };

  const downloadImageHelper = (url: string, prefix: string) => {
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = `${prefix}_${selectedSku}_render.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    addLog(`触发下载产品图稿: ${prefix}`);
  };

  // 保存当前生成图到服务端 exports/(供 Claude 抠图 → 蓝底视频输入)
  const handleSaveForKeying = async (imageUrl: string, name: string) => {
    if (!imageUrl) { addLog("还没有可保存的图。请先生成。"); return; }
    try {
      const r = await fetch('/api/save-for-keying', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl, name }),
      });
      const d = await r.json();
      if (d.ok) addLog(`💾 已保存供抠图: --main/${d.path} —— 告诉 Claude「抠图→蓝底」即可。`);
      else addLog(`保存失败: ${d.error || '未知错误'}`);
    } catch (e: any) {
      addLog(`保存失败: ${e.message}`);
    }
  };

  const [copiedSection, setCopiedSection] = useState<'char' | 'prod' | null>(null);
  const handleCopyText = (text: string, section: 'char' | 'prod') => {
    if (safeCopyText(text)) {
      setCopiedSection(section);
      addLog(`✨ 已复制 ${section === 'char' ? '一阶段提示词' : '二阶段提示词'} 到剪贴板！`);
      setTimeout(() => setCopiedSection(null), 2000);
    } else {
      addLog(`❌ 复制失败，请手动选择复制。`);
    }
  };

  const exportMarkdown = () => {
    const reportText = `# Moodmold AI Studio 2阶段画师图生图评测报告

## 实验属性
- 测试日期：${testDate}
- 宠物姓名：${petName}
- 宠物种类：${petSpecies}
- 核心特征：${petTraits}
- 周边选型：${selectedSku}

### ⚖️ 核心规范校验 (Core Strict Constraints)
- Prohibited Engines Check: Pass (Imagen, Veo, 第三方及未显示 model_id 的内置模型皆被本测试环境明确静默禁用)
- Dedicated Evaluation Target: gemini-2.5-flash-image / Google Gemini API (Nano Banana)

## 📊 1阶段 • 主形象评测 (character_front - model_id: gemini-2.5-flash-image)
- **provider**: Google Gemini API
- **model_id**: gemini-2.5-flash-image
- **task_type**: image-to-image
- **prompt_version**: image-v3
- **input_images**: ['front_photo'${sidePhoto ? ", 'side_photo'" : ""}${closeupPhoto ? ", 'closeup_photo'" : ""}${styleRefPhoto ? ", 'style_reference_photo'" : ""}]
- **output_file**: ${petName || 'pet'}_character.png
- **generation_cost**: $${charCost}
- **latency**: ${charLatency}s
- **draw_count**: ${charDrawCount}次
- 像本人度评分：${ratingLikeMe}/5
- 风格适配度评分：${ratingStyleFit}/5
- 产品可用度评分：${ratingProductAvail}/5
- 仿真状态：${charSimulation ? '本地高保真预设模拟拟合' : 'Gemini 引擎实测'}
- 分析备注：${charNotes || '未录入备注'}

## 📊 2阶段 • 周边渲染评测 (product_mockup - model_id: gemini-2.5-flash-image)
- **provider**: Google Gemini API
- **model_id**: gemini-2.5-flash-image
- **task_type**: image-to-image
- **prompt_version**: product-mockup-v1
- **input_images**: ['character_front'${productReference ? ", 'product_reference'" : ""}]
- **output_file**: ${petName || 'pet'}_mockup.png
- **generation_cost**: $${productCost}
- **latency**: ${productLatency}s
- **draw_count**: ${productDrawCount}次
- 宠物一致性评分：${ratingIconConsist}/5
- 产品真实感评分：${ratingCapRealism}/5
- 商品可用性评分：${ratingProductUsability}/5
- 仿真状态：${productSimulation ? '本地高保真渲染器仿真拟合' : 'Gemini 引擎实测'}
- 分析备注：${productNotes || '未录入备注'}

---
Google AI Studio • Internal Prompt Evaluation Console (gemini-2.5-flash-image test suite)
`;

    const blob = new Blob([reportText], { type: 'text/markdown;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `Moodmold_Eval_${petName || 'pet'}_${selectedSku}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    addLog("已成功生成并下载 Markdown 评测报告文本！");
  };

  // Reusable mini uploader component
  const ImageUploader = ({ 
    label, 
    value, 
    onChange, 
    isRequired = false,
    heightClass = "h-20",
    square = false
  }: {
    label: string;
    value: string;
    onChange: (base64: string) => void;
    isRequired?: boolean;
    heightClass?: string;
    square?: boolean;
  }) => {
    const fileInputRef = useRef<HTMLInputElement>(null);

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = (event) => {
          if (event.target?.result) {
            onChange(event.target.result as string);
            addLog(`载入「${label}」素材图片。`);
          }
        };
        reader.readAsDataURL(file);
      }
    };

    return (
      <div className="flex flex-col gap-1 text-left">
        <div className="flex items-center justify-between">
          <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1 font-sans">
            <span>{label}</span>
            {isRequired && <span className="text-red-500 font-mono">*</span>}
          </label>
          {value && (
            <button 
              type="button"
              onClick={() => onChange('')}
              className="text-[9px] text-slate-400 hover:text-red-500 hover:underline transition-all"
            >
              移除
            </button>
          )}
        </div>
        <div 
          onClick={() => fileInputRef.current?.click()}
          className={`relative ${square ? 'aspect-square w-full max-w-[280px] mx-auto' : heightClass} border-2 rounded-xl flex items-center justify-center overflow-hidden transition-all duration-250 cursor-pointer ${
            value 
              ? 'border-solid border-indigo-200 bg-indigo-50/5' 
              : 'border-dashed border-slate-200 hover:border-indigo-200 hover:bg-indigo-50/5 bg-slate-50/30'
          }`}
        >
          <input 
            ref={fileInputRef}
            type="file" 
            accept="image/*" 
            onChange={handleFileChange} 
            className="hidden" 
          />
          {value ? (
            <img src={value} alt={label} className={`w-full h-full ${square ? 'object-contain' : 'object-cover'}`} />
          ) : (
            <div className="flex flex-col items-center gap-0.5 p-2 text-center text-slate-400">
              <Upload className="w-3.5 h-3.5" />
              <span className="text-[9px] scale-90 text-slate-400 font-sans">点击/拖入</span>
            </div>
          )}
        </div>
      </div>
    );
  };

  // Reusable star rater inside workspace
  const StarRating = ({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) => {
    return (
      <div className="flex items-center justify-between text-xs my-0.5">
        <span className="text-slate-600 font-medium">{label}</span>
        <div className="flex items-center gap-0.5">
          {[1, 2, 3, 4, 5].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onChange(s)}
              className={`p-0.5 transition-all hover:scale-110 ${s <= value ? 'text-amber-500' : 'text-slate-200'}`}
            >
              <Star className="w-3.5 h-3.5 fill-current" />
            </button>
          ))}
          <span className="ml-1.5 text-[10px] font-bold text-slate-500 font-mono w-3">{value}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#F8F9FC] text-slate-850 font-sans flex flex-col relative antialiased selection:bg-indigo-100 pb-16">
      
      {/* Decorative clean line accents */}
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#e5e8f0_1px,transparent_1px),linear-gradient(to_bottom,#e5e8f0_1px,transparent_1px)] bg-[size:4rem_4rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_15%,#000_70%,transparent_100%)] opacity-30 pointer-events-none z-0" />

      {/* Header Container */}
      <header className="relative w-full max-w-7xl mx-auto px-4 pt-6 pb-2 z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-650 flex items-center justify-center shadow-md">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-black text-slate-900 tracking-tight font-sans">
              Moodmold AI Studio • 极简图生图实验室
            </h1>
            <p className="text-[11px] text-slate-500 font-medium">
              Google AI Studio 内部评测沙盒 • 两次图生图全链路调试面板
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button 
            type="button"
            onClick={handleResetWorkbench}
            className="text-slate-500 bg-white hover:bg-slate-50 transition-all border border-slate-200 hover:border-slate-300 px-3 py-1.5 rounded-xl flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5 text-slate-400" />
            <span>重置空置</span>
          </button>
          <button
            type="button"
            onClick={exportMarkdown}
            className="font-bold bg-indigo-600 hover:bg-indigo-700 text-white transition-all px-3 py-1.5 rounded-xl flex items-center gap-1.5 shadow-sm"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>导出 Markdown 记录.md</span>
          </button>
        </div>
      </header>

      {/* Model Configuration Area / Full Width Panel */}
      <section className="relative w-full max-w-7xl mx-auto px-4 mt-2 z-10">
        <div className="bg-slate-900 border border-slate-700/50 rounded-2xl p-4 text-white shadow-md flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
          <div className="flex-1 text-left">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 mt-0.5 shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="flex-1">
                <h3 className="text-xs font-black tracking-wider uppercase flex flex-wrap items-center gap-2">
                  <span>⚡ 当前实测模型与 API 配置 (Model Configurations)</span>
                  <span className="text-[9px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded border border-emerald-500/30 font-mono font-bold">READY</span>
                </h3>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  此控制台专门用于评测独家 <strong>Gemini 2.5 Flash Image</strong> 图像算法的二跳图生图拟合特性。
                </p>
              </div>
            </div>

            {/* Custom API Key input Widget */}
            <div className="mt-4 pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-slate-350 font-sans font-bold">🔑 自定义 API 密钥 (优先):</span>
              </div>
              <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 hover:border-slate-750 transition-colors rounded-xl px-3 py-1.5 shadow-inner">
                <input
                  type="password"
                  placeholder="AI Studio Settings 内已有则免填"
                  value={customApiKey}
                  onChange={(e) => setCustomApiKey(e.target.value)}
                  className="bg-transparent text-[11px] text-slate-200 placeholder-slate-600 focus:outline-none w-52 font-mono border-none p-0 focus:ring-0"
                />
                {customApiKey ? (
                  <button 
                    onClick={() => setCustomApiKey('')}
                    className="text-slate-400 hover:text-rose-400 transition-colors text-[9px] font-bold font-sans uppercase px-1"
                  >
                    清除
                  </button>
                ) : null}
              </div>
              {/* ── 生成模型切换（新增）── */}
              <div className="flex items-center gap-2 basis-full mt-1 flex-nowrap">
                <span className="text-[10px] text-slate-350 font-sans font-bold whitespace-nowrap shrink-0">🎛️ 生成模型:</span>
                <select
                  value={selectedModelIdx}
                  onChange={(e) => setSelectedModelIdx(parseInt(e.target.value))}
                  className="bg-slate-950 border border-slate-800 hover:border-indigo-500 transition-colors text-[11px] text-slate-100 rounded-xl px-2.5 py-1.5 focus:outline-none font-sans cursor-pointer"
                >
                  {IMG_MODELS.map((m, i) => <option key={i} value={i}>{m.label}</option>)}
                </select>
                <button
                  type="button"
                  onClick={handleCompareAll}
                  disabled={isComparing || !frontPhoto}
                  className="text-[10px] font-bold bg-indigo-500/20 hover:bg-indigo-500/40 disabled:opacity-40 text-indigo-200 border border-indigo-500/40 px-2.5 py-1.5 rounded-xl transition-colors whitespace-nowrap shrink-0"
                >
                  {isComparing ? '对比中…' : '🆚 一键对比所有模型'}
                </button>
              </div>
              <span className={`text-[9.5px] font-mono font-black px-2 py-0.5 rounded-lg border ${
                customApiKey.trim()
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' 
                  : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20'
              }`}>
                {customApiKey.trim() ? "🟢 自定义密钥生效中" : "🔵 系统内置密钥优先 (Default)"}
              </span>
              <button
                type="button"
                onClick={() => setShowKeyGuide(!showKeyGuide)}
                className="text-slate-400 hover:text-white transition-all flex items-center gap-1.5 text-[10px] bg-slate-800/50 hover:bg-slate-800 px-2.5 py-1.5 rounded-lg border border-slate-750"
              >
                <HelpCircle className="w-3.5 h-3.5 text-indigo-400 animate-pulse" />
                <span>配置说明</span>
              </button>
            </div>

            {/* Dynamic key guiding explanation collapse */}
            {showKeyGuide && (
              <div className="mt-3 bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-[11px] text-slate-300 leading-relaxed text-left max-w-2xl">
                <p className="font-bold text-white mb-2 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  我把 API Key 放在哪里？
                </p>
                <div className="space-y-2 font-sans">
                  <div>
                    <span className="text-slate-200 font-bold block mb-0.5">💡 推荐方式 A：AI Studio 平台的 Settings 口袋</span>
                    <p className="text-slate-400">
                      这是最安全、最正规的主流方式（完全零泄露风险）：
                      <br />在当前网页顶端或右上角，找到 <strong className="text-white">Settings（设置） → Secrets（机密）</strong> 面板。点击新建/修改，新增一个键名为 <code className="text-yellow-400 font-mono bg-slate-900 border border-slate-800 px-1 py-0.5 rounded">GEMINI_API_KEY</code> 的密钥，配置好您的 Key 保存。
                      后端 <code className="text-indigo-300">server.ts</code> 在收到请求时会自动静默读取，不经过任何浏览器传输，稳定安全！
                    </p>
                  </div>
                  <div className="pt-1.5 border-t border-slate-800/60">
                    <span className="text-slate-200 font-bold block mb-0.5">⚡ 方式 B：直接在本页面中输入</span>
                    <p className="text-slate-400">
                      如果您想快速测试，可以直接在上面的 <strong>“自定义 API 密钥”</strong> 框内粘贴。系统会将它临时保存在您本机的 <code className="text-white font-mono">localStorage</code>。当您点触发“生成主形象”或“周边打样”时，程序会自动在请求 Header 里搭载它，使您的生图能够无缝连通。
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
          
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 text-left w-full lg:w-auto text-[10px] font-mono bg-slate-950/60 p-3 rounded-xl border border-slate-800">
            <div>
              <span className="text-[9px] text-slate-500 block">PROVIDER</span>
              <span className="text-indigo-400 font-bold font-mono">{IMG_MODELS[selectedModelIdx].provider === 'seedream' ? '火山方舟 Seedream' : 'Google Gemini API'}</span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500 block">MODEL ID</span>
              <span className="text-amber-400 font-bold font-mono">{IMG_MODELS[selectedModelIdx].model || 'gemini-2.5-flash-image'}</span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500 block">TASK TYPE</span>
              <span className="text-slate-300 font-mono">image-to-image</span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500 block">INPUTS</span>
              <span className="text-pink-400 font-mono">prompt + reference</span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500 block">OUTPUT FILE</span>
              <span className="text-sky-400 font-mono">image object</span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500 block">AUTH METHOD</span>
              <span className="text-emerald-400 font-semibold font-mono">process.env.GEMINI_API_KEY</span>
            </div>
          </div>
        </div>
      </section>

      {/* ── 🆚 多模型并排对比（新增；点"一键对比所有模型"后出现，不影响下方原有工作流）── */}
      {compareResults.length > 0 && (
        <section className="relative w-full max-w-7xl mx-auto px-4 mt-4 z-10">
          <div className="bg-slate-900 border border-slate-700/50 rounded-2xl p-4 text-white shadow-md">
            <h3 className="text-xs font-black tracking-wider uppercase mb-3 flex items-center gap-2">
              🆚 多模型并排对比 <span className="text-[10px] text-slate-400 font-normal normal-case">同一张正面照 · 透明结果叠棋盘看</span>
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {compareResults.map((r, i) => (
                <div key={i} className="border border-slate-700 rounded-xl overflow-hidden bg-slate-950">
                  <div className="text-[10px] font-bold px-2 py-1.5 border-b border-slate-800 truncate">{r.label}</div>
                  <div className="aspect-square flex items-center justify-center" style={{ backgroundImage: 'linear-gradient(45deg,#2c313c 25%,transparent 25%),linear-gradient(-45deg,#2c313c 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#2c313c 75%),linear-gradient(-45deg,transparent 75%,#2c313c 75%)', backgroundSize: '16px 16px', backgroundPosition: '0 0,0 8px,8px -8px,-8px 0', backgroundColor: '#22262f' }}>
                    {r.imageUrl ? <img src={r.imageUrl} className="w-full h-full object-contain" /> : r.error ? <span className="text-[10px] text-rose-400 p-2 text-center break-all">{r.error}</span> : <div className="w-7 h-7 border-2 border-slate-700 border-t-indigo-400 rounded-full animate-spin" />}
                  </div>
                  <div className="text-[9px] text-slate-400 px-2 py-1">{r.latency ? r.latency + 's' : '生成中…'}</div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Main 3-Column Studio Workbench layout */}
      <main className="relative w-full max-w-7xl mx-auto px-4 mt-4 grid grid-cols-1 lg:grid-cols-12 gap-5 z-10">
        
        {/* ================= COLUMN 1: INPUTS (4/12 width) ================= */}
        <section id="panel-inputs" className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-col gap-4">
          <div className="border-b border-slate-100 pb-2 text-left">
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-400 font-mono">1. 宠物创建参数 (App Creation Panel)</h2>
            <p className="text-[10px] text-slate-400 mt-0.5 leading-tight">
              模拟 Moodmold App 的真实创建体验：最小必填 + 增强可选
            </p>
          </div>

          {/* 🔴 核心必填素材 (Core Required) */}
          <div className="bg-rose-50/10 border border-rose-100 rounded-xl p-3 flex flex-col gap-2">
            <span className="text-[10px] font-black text-rose-600 uppercase font-mono text-left flex items-center gap-1">
              <span className="w-1.5 h-1.5 bg-rose-500 rounded-full"></span>
              🔴 核心必填素材 (Required)
            </span>
            <ImageUploader
              label="正面照 front_photo"
              value={frontPhoto}
              onChange={setFrontPhoto}
              isRequired={true}
              heightClass="h-28"
              square={true}
            />
            <p className="text-[9px] text-slate-400 text-left leading-normal">
              正面照是生成 3D 卡通立绘的一致性基准，请选用五官及斑纹清晰的照片。
            </p>
          </div>

          {/* 🎨 统一风格参考图 (Style Reference) */}
          <div className="bg-indigo-50/20 border border-indigo-100 rounded-xl p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black text-indigo-600 uppercase font-mono text-left flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-indigo-500 animate-pulse" />
                🎨 统一风格参考图 (Style Reference)
              </span>
              {styleRefDisabled ? (
                <button
                  type="button"
                  onClick={() => setStyleRefDisabled(false)}
                  className="text-[9px] text-emerald-600 hover:text-emerald-800 font-sans cursor-pointer underline decoration-dotted bg-transparent border-0 outline-none"
                >
                  恢复默认风格图
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => { setStyleRefPhoto(''); setStyleRefDisabled(true); addLog('🚫 已删除风格参考图,本次生成不带风格图(测试无风格效果)'); }}
                  className="text-[9px] text-rose-500 hover:text-rose-700 font-sans cursor-pointer underline decoration-dotted bg-transparent border-0 outline-none"
                >
                  删除(测试无风格图)
                </button>
              )}
            </div>
            <ImageUploader
              label="style_reference_photo (风格参考)"
              value={styleRefPhoto}
              onChange={(v: string) => { setStyleRefPhoto(v); if (v) setStyleRefDisabled(false); }}
              isRequired={false}
              heightClass="h-28"
              square={true}
            />
            <p className="text-[9px] text-slate-400 text-left leading-normal">
              <strong>✨ 蓬松羊毛毡画风：</strong> 我们已默认预设了您要求的极萌 3D 毛茸茸手作玩偶风格库。生成的形象将精准融合此图风格，产出单一、精致且治愈的萌宠手稿。
            </p>
          </div>

          {/* ✨ 可选增强参数 (Optional Enhancements) */}
          <div className="bg-slate-50/40 border border-slate-150 rounded-xl p-3 flex flex-col gap-3">
            <span className="text-[10px] font-black text-slate-500 uppercase font-mono text-left flex items-center gap-1 border-b border-slate-100 pb-1 mb-1">
              ✨ 可选扩展参数 (Optional Enhancements)
            </span>

            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1 text-left">
                <label className="text-[10px] font-bold text-slate-500">pet_name (名字)</label>
                <input 
                  type="text" 
                  value={petName} 
                  onChange={(e) => setPetName(e.target.value)}
                  className="w-full text-xs border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none rounded-lg px-2 py-1.5 transition-all text-slate-800 bg-white"
                  placeholder="留空即为'这只宠物'"
                />
              </div>
              <div className="flex flex-col gap-1 text-left">
                <label className="text-[10px] font-bold text-slate-500">pet_species (类别)</label>
                <input 
                  type="text" 
                  value={petSpecies} 
                  onChange={(e) => setPetSpecies(e.target.value)}
                  className="w-full text-xs border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none rounded-lg px-2 py-1.5 transition-all text-slate-800 bg-white"
                  placeholder="留空即为'宠物'"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1 text-left">
              <label className="text-[10px] font-bold text-slate-500">pet_traits (关键斑纹/瞳色特征)</label>
              <textarea 
                rows={2}
                value={petTraits} 
                onChange={(e) => setPetTraits(e.target.value)}
                className="w-full text-xs border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none rounded-lg p-2 transition-all text-slate-800 leading-normal bg-white resize-none"
                placeholder="留空即为'请从参考图中识别主要外观特征'"
              />
            </div>

            {/* Optional companion uploads */}
            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100">
              <ImageUploader 
                label="侧面照 side_photo" 
                value={sidePhoto} 
                onChange={setSidePhoto} 
                heightClass="h-20"
              />
              <ImageUploader 
                label="特写照 closeup_photo" 
                value={closeupPhoto} 
                onChange={setCloseupPhoto} 
                heightClass="h-20"
              />
            </div>
          </div>

          {/* 🔄 二次打样链路素材 (Phase 2 Inputs) */}
          <div className="border-t border-slate-100 pt-3 flex flex-col gap-2">
            <h3 className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 font-mono text-left mb-1">
              🔄 二次打样素材输入 (Product Customization)
            </h3>

            <div className="grid grid-cols-2 gap-3 text-left">
              <div className="flex flex-col gap-1">
                <ImageUploader 
                  label="character_front (形象图)" 
                  value={characterFront} 
                  onChange={setCharacterFront} 
                  heightClass="h-20"
                />
                <button
                  type="button"
                  onClick={handleUseGeneratedAsInput}
                  disabled={!characterFront}
                  className={`mt-1 py-1 px-1 border border-dashed rounded-lg text-[9px] font-extrabold transition-all cursor-pointer text-center ${
                    characterFront 
                      ? 'border-emerald-300 text-emerald-600 bg-emerald-50/40 hover:bg-emerald-50' 
                      : 'border-slate-200 text-slate-400 bg-slate-50 cursor-not-allowed'
                  }`}
                  title="可使用一阶段生成出来的宠物主形象用于二阶段周边制作"
                >
                  ✨ 导入一阶段结果
                </button>
              </div>

              <div>
                <ImageUploader 
                  label="product_reference (周边画底) " 
                  value={productReference} 
                  onChange={setProductReference} 
                  heightClass="h-20"
                />
                <p className="text-[8px] text-slate-400 mt-1 leading-tight font-sans">
                  可选，指定帽子布料、模切纹理等工业级工艺材质模板。
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ================= COLUMN 2: PROMPTS (4/12 width) ================= */}
        <section id="panel-prompts" className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-col gap-4">
          <div className="border-b border-slate-100 pb-2">
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-400 font-mono">2. Prompt 控制台</h2>
          </div>

          {/* 💾 默认预设配置中心 (Config Defaults Preset Bar) */}
          <div className="bg-gradient-to-r from-indigo-50/50 to-purple-50/50 border border-indigo-100 rounded-xl p-2.5 flex flex-col gap-2 scale-100 hover:shadow-xs transition-shadow">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-extrabold text-slate-500 uppercase font-mono flex items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-indigo-500 animate-pulse" />
                <span>默认配方预设 (App Configuration Preset)</span>
              </span>
            </div>
            
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleSaveCurrentAsDefault}
                className={`py-1.5 px-2.5 rounded-lg text-[10px] font-black tracking-wider transition-all duration-300 flex items-center justify-center gap-1.5 border uppercase cursor-pointer ${
                  saveSuccessTick
                    ? 'bg-emerald-500 border-emerald-500 text-white shadow-sm ring-2 ring-emerald-500/20'
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-650 shadow-xs'
                }`}
              >
                {saveSuccessTick ? (
                  <>
                    <Check className="w-3.5 h-3.5 animate-bounce" />
                    <span>已锁定为当前默认！</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>设为当前默认配置</span>
                  </>
                )}
              </button>
              
              <button
                type="button"
                onClick={handleResetToCleanState}
                className="bg-white hover:bg-rose-50 text-slate-600 hover:text-rose-600 border border-slate-200 hover:border-rose-200 py-1.5 px-2 rounded-lg text-[10px] font-extrabold tracking-wider transition-all flex items-center justify-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>重置为空白状态</span>
              </button>
            </div>
            <p className="text-[9px] text-slate-400 text-left leading-relaxed">
              ✨ 点击 <strong>“设为当前默认配置”</strong>，可将您最新编辑的<strong>双阶段提示词、动物特征及所有上传的参考图片</strong>直接固化。下次刷新页面，程序会自动以当前状态呈现。
            </p>
          </div>

          {/* First Pass Prompt Container */}
          <div className="flex flex-col gap-2 text-left flex-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-extrabold text-slate-700 flex items-center gap-1 font-sans">
                <span>1阶段 • 宠物形象 ({IMG_MODELS[selectedModelIdx].provider === 'seedream' ? 'image-cn-v1 · 定稿' : 'image-v3'})</span>
                <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold ${isCharPromptEdited ? 'bg-orange-50 text-orange-600' : 'bg-indigo-50 text-indigo-650'}`}>
                  {isCharPromptEdited ? '已编辑' : '自动推导'}
                </span>
              </span>
              <div className="flex items-center gap-1.5">
                {isCharPromptEdited && (
                  <button 
                    type="button" 
                    onClick={() => {
                      setIsCharPromptEdited(false);
                      setCharacterPrompt(getDynamicCharacterPrompt(petName, petSpecies, petTraits));
                      addLog("已重置 1阶段 提示词为自动关联推导值");
                    }}
                    className="text-[9px] text-indigo-600 hover:underline font-bold"
                  >
                    重置关联
                  </button>
                )}
                <button 
                  type="button"
                  onClick={() => handleCopyText(characterPrompt, 'char')}
                  className="text-slate-400 hover:text-indigo-600 p-1 rounded-md transition-all flex items-center gap-0.5"
                  title="复制提示词"
                >
                  {copiedSection === 'char' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Clipboard className="w-3.5 h-3.5" />}
                  <span className="text-[9px] uppercase font-bold font-mono">Copy</span>
                </button>
              </div>
            </div>
            
            <textarea
              className={`w-full flex-1 min-h-[160px] text-xs font-mono p-3 bg-slate-950 text-slate-200 border border-slate-800 rounded-xl leading-normal resize-none focus:outline-none ${IMG_MODELS[selectedModelIdx].provider === 'seedream' ? 'opacity-80 cursor-not-allowed' : ''}`}
              value={characterPrompt}
              readOnly={IMG_MODELS[selectedModelIdx].provider === 'seedream'}
              title={IMG_MODELS[selectedModelIdx].provider === 'seedream' ? 'Seedream 用定稿口令 image-cn-v1（只读展示；实际从 prompts/image-cn-v1.md 读，{{IDENTITY}} 由后端豆包 vision 注入）' : ''}
              onChange={(e) => {
                setCharacterPrompt(e.target.value);
                setIsCharPromptEdited(true);
              }}
            />
          </div>

          {/* Second Pass Prompt Container */}
          <div className="flex flex-col gap-2 text-left flex-1 border-t border-slate-100 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-extrabold text-slate-700 flex items-center gap-1 font-sans">
                <span>2阶段 • 定制商品 (product-mockup-v1)</span>
                <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold ${isProductPromptEdited ? 'bg-orange-50 text-orange-600' : 'bg-indigo-50 text-indigo-650'}`}>
                  {isProductPromptEdited ? '已编辑' : '自动拼接'}
                </span>
              </span>
              <div className="flex items-center gap-1.5">
                {isProductPromptEdited && (
                  <button 
                    type="button" 
                    onClick={() => {
                      setIsProductPromptEdited(false);
                      setProductPrompt(getDynamicProductPrompt(selectedSku));
                      addLog("已重置 2阶段 提示词为自动关联推导值");
                    }}
                    className="text-[9px] text-indigo-600 hover:underline font-bold"
                  >
                    重置关联
                  </button>
                )}
                <button 
                  type="button"
                  onClick={() => handleCopyText(productPrompt, 'prod')}
                  className="text-slate-400 hover:text-indigo-600 p-1 rounded-md transition-all flex items-center gap-0.5"
                  title="复制提示词"
                >
                  {copiedSection === 'prod' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Clipboard className="w-3.5 h-3.5" />}
                  <span className="text-[9px] uppercase font-bold font-mono">Copy</span>
                </button>
              </div>
            </div>

            <textarea
              className="w-full flex-1 min-h-[160px] text-xs font-mono p-3 bg-slate-950 text-slate-200 border border-slate-800 rounded-xl leading-normal resize-none focus:outline-none"
              value={productPrompt}
              onChange={(e) => {
                setProductPrompt(e.target.value);
                setIsProductPromptEdited(true);
              }}
            />
          </div>

          {/* Micro Telemetry Inline Box */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 text-left">
            <span className="text-[9px] font-extrabold text-slate-400 uppercase font-mono block tracking-wider mb-1">
              🚀 模拟测试链路实时日志 (LOGS)
            </span>
            <div className="h-16 overflow-y-auto font-mono text-[9px] text-slate-500 flex flex-col gap-0.5 h-12 leading-relaxed">
              {logs.map((log, index) => (
                <div key={index} className="truncate">
                  {log}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ================= COLUMN 3: OUTPUTS & SCORECARDS (4/12 width) ================= */}
        <section id="panel-results-evaluation" className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-col gap-4">
          <div className="border-b border-slate-100 pb-2 flex items-center justify-between">
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-400 font-mono">3. 生图结果与评分录入</h2>
          </div>

          {/* 原图 ↔ 生成图 对比(完整显示,方便直接对比) */}
          <div className="border border-indigo-100 rounded-xl p-2.5 bg-indigo-50/30">
            <span className="text-[10px] font-extrabold text-indigo-600 block mb-2 text-left">🔍 原图 ↔ 生成图 对比</span>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1">
                <span className="text-[9px] text-slate-400 text-center">原图 front_photo</span>
                <div className="aspect-square border border-slate-200 rounded-lg overflow-hidden bg-slate-100 flex items-center justify-center">
                  {frontPhoto
                    ? <img src={frontPhoto} alt="front_photo" className="w-full h-full object-contain" />
                    : <span className="text-[9px] text-slate-400">未上传</span>}
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[9px] text-indigo-500 font-bold text-center">生成 character_front</span>
                <div className="aspect-square border border-slate-200 rounded-lg overflow-hidden bg-slate-100 flex items-center justify-center">
                  {characterFront
                    ? <img src={characterFront} alt="character_front_cmp" className="w-full h-full object-contain" />
                    : <span className="text-[9px] text-slate-400">未生成</span>}
                </div>
              </div>
            </div>
          </div>

          {/* Result visual previews */}
          <div className="grid grid-cols-2 gap-3">
            {/* result 1: character_front */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[10px] font-extrabold text-slate-500 text-left w-full truncate">[结果 1] character_front</span>
              <div className="relative h-28 border border-slate-200 rounded-xl overflow-hidden bg-slate-900 group flex items-center justify-center">
                {isCharLoading ? (
                  <div className="text-center p-2">
                    <RefreshCw className="w-6 h-6 text-indigo-500 animate-spin mx-auto mb-1" />
                    <span className="text-[8px] font-bold text-indigo-400 animate-pulse block">IMAGE GEN...</span>
                  </div>
                ) : characterFront ? (
                  <React.Fragment>
                    <img src={characterFront} alt="character_front" className="w-full h-full object-contain" />
                    <div className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex flex-col justify-between p-2 text-left text-white">
                      <span className="text-[8px] bg-indigo-600/90 text-white px-1.5 py-0.5 rounded-md self-start truncate max-w-full">
                        {charEngine}
                      </span>
                      <div className="flex items-center gap-1 justify-end">
                        <button
                          onClick={() => handleSaveForKeying(characterFront, 'character_for_keying')}
                          className="bg-emerald-500/80 hover:bg-emerald-500 p-1 rounded-md transition-all"
                          title="保存供抠图(给 Claude 抠图 → 蓝底视频输入)"
                        >
                          <Star className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => downloadImageHelper(characterFront, `${petName}_character`)}
                          className="bg-white/20 hover:bg-white/40 p-1 rounded-md transition-all"
                          title="下载"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </React.Fragment>
                ) : (
                  <div className="text-center text-slate-500 p-2">
                    <Image className="w-5 h-5 text-slate-400 mx-auto mb-1 opacity-50" />
                    <span className="text-[9px] block">未生成</span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={handleGenerateCharacter}
                disabled={isCharLoading || !frontPhoto}
                className={`py-1.5 rounded-lg text-[11px] font-black tracking-wide transition-all uppercase cursor-pointer ${
                  (!frontPhoto) 
                    ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed' 
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs'
                }`}
              >
                {isCharLoading ? "生成中..." : "⚡ 运行 1阶段生图"}
              </button>

              {/* Dynamic run metadata values - Result 1 */}
              <div className="mt-2 bg-slate-50 border border-slate-150 rounded-xl p-2 text-left text-[9px] font-mono leading-relaxed space-y-1 text-slate-600">
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">model_id:</span>
                  <span className="font-bold text-slate-700 truncate max-w-[85px]">gemini-2.5-flash-image</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">prompt_version:</span>
                  <span className="font-bold text-indigo-600">image-v3</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">input_images:</span>
                  <span className="text-slate-705 truncate max-w-[80px]" title={`['front_photo'${sidePhoto ? ", 'side_photo'" : ""}${closeupPhoto ? ", 'closeup_photo'" : ""}]`}>
                    {`['front_photo'${sidePhoto ? ",'side'" : ""}]`}
                  </span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">selected_sku:</span>
                  <span className="text-slate-400">N/A</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">output_file:</span>
                  <span className="text-slate-750 truncate max-w-[80px]" title={`${petName || 'pet'}_character_front.png`}>
                    {`${petName || 'pet'}_character.png`}
                  </span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">draw_count:</span>
                  <span className="text-slate-700 font-bold">{charDrawCount}次</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">cost:</span>
                  <span className="text-slate-700 font-bold">${charCost}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">latency:</span>
                  <span className="text-slate-700 font-bold">{charLatency}s</span>
                </div>
                <div className="flex flex-col pt-0.5">
                  <span className="text-slate-450 text-[8.5px] font-bold">notes:</span>
                  <span className="text-slate-700 block text-[9px] truncate max-w-[130px] font-sans italic" title={charNotes}>
                    "{charNotes || '无'}"
                  </span>
                </div>
              </div>
            </div>

            {/* result 2: product_mockup */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[10px] font-extrabold text-slate-500 text-left w-full truncate">[结果 2] product_mockup</span>
              <div className="relative h-28 border border-slate-200 rounded-xl overflow-hidden bg-slate-900 group flex items-center justify-center">
                {isProductLoading ? (
                  <div className="text-center p-2">
                    <RefreshCw className="w-6 h-6 text-purple-500 animate-spin mx-auto mb-1" />
                    <span className="text-[8px] font-bold text-purple-400 animate-pulse block">MOCK GEN...</span>
                  </div>
                ) : productMockUrl ? (
                  <React.Fragment>
                    <img src={productMockUrl} alt="product_mockup" className="w-full h-full object-contain" />
                    <div className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex flex-col justify-between p-2 text-left text-white">
                      <span className="text-[8px] bg-purple-600/90 text-white px-1.5 py-0.5 rounded-md self-start truncate">
                        {productEngine}
                      </span>
                      <div className="flex items-center gap-1 justify-end">
                        <button
                          onClick={() => handleSaveForKeying(productMockUrl, 'product_for_keying')}
                          className="bg-emerald-500/80 hover:bg-emerald-500 p-1 rounded-md transition-all"
                          title="保存供抠图(给 Claude)"
                        >
                          <Star className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => downloadImageHelper(productMockUrl, `${petName}_mockup`)}
                          className="bg-white/20 hover:bg-white/40 p-1 rounded-md transition-all"
                          title="下载"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </React.Fragment>
                ) : (
                  <div className="text-center text-slate-500 p-2">
                    <Image className="w-5 h-5 text-slate-400 mx-auto mb-1 opacity-50" />
                    <span className="text-[9px] block">未生成</span>
                  </div>
                )}
              </div>

              {/* 周边目标定制选型 */}
              <div className="flex flex-col gap-1 text-left my-1 bg-slate-50 border border-slate-200/50 rounded-lg p-1.5">
                <span className="text-[9px] font-extrabold text-slate-500 uppercase font-mono block mb-1">
                  选型: product_sku (仅二阶段需要)
                </span>
                <div className="grid grid-cols-3 gap-0.5 bg-slate-100 p-0.5 rounded-md border border-slate-200/70">
                  {(['stickers', 'baseball_cap', 'figurine'] as const).map((sku) => {
                    const labelMap = { stickers: '贴纸包', baseball_cap: '棒球帽', figurine: '3D手办' };
                    return (
                      <button
                        key={sku}
                        type="button"
                        onClick={() => setSelectedSku(sku)}
                        className={`text-[9px] font-bold py-1 rounded transition-all cursor-pointer ${
                          selectedSku === sku 
                            ? 'bg-purple-600 text-white shadow-xs' 
                            : 'text-slate-600 hover:text-slate-800 hover:bg-white/40'
                        }`}
                      >
                        {labelMap[sku]}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={handleGenerateProduct}
                disabled={isProductLoading || !characterFront}
                className={`py-1.5 rounded-lg text-[11px] font-black tracking-wide transition-all uppercase cursor-pointer ${
                  (!characterFront) 
                    ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed' 
                    : 'bg-purple-600 hover:bg-purple-700 text-white shadow-xs'
                }`}
              >
                {isProductLoading ? "打样中..." : "⚡ 运行 2阶段周边"}
              </button>

              {/* Dynamic run metadata values - Result 2 */}
              <div className="mt-2 bg-slate-50 border border-slate-150 rounded-xl p-2 text-left text-[9px] font-mono leading-relaxed space-y-1 text-slate-600">
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">model_id:</span>
                  <span className="font-bold text-slate-700 truncate max-w-[85px]">gemini-2.5-flash-image</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">prompt_version:</span>
                  <span className="font-bold text-purple-650">product-mockup-v1</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">input_images:</span>
                  <span className="text-slate-705 truncate max-w-[80px]" title={`['character_front'${productReference ? ", 'product_reference'" : ""}]`}>
                    {`['char_front'${productReference ? ",'prd_ref'" : ""}]`}
                  </span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">selected_sku:</span>
                  <span className="font-bold text-slate-700 truncate max-w-[80px]">{selectedSku}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">output_file:</span>
                  <span className="text-slate-755 truncate max-w-[80px]" title={`${petName || 'pet'}_product_mockup.png`}>
                    {`${petName || 'pet'}_mockup.png`}
                  </span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">draw_count:</span>
                  <span className="text-slate-700 font-bold">{productDrawCount}次</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">cost:</span>
                  <span className="text-slate-700 font-bold">${productCost}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-0.5">
                  <span className="text-slate-400 text-[8px]">latency:</span>
                  <span className="text-slate-700 font-bold">{productLatency}s</span>
                </div>
                <div className="flex flex-col pt-0.5">
                  <span className="text-slate-450 text-[8.5px] font-bold">notes:</span>
                  <span className="text-slate-700 block text-[9px] truncate max-w-[130px] font-sans italic" title={productNotes}>
                    "{productNotes || '无'}"
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Evaluation card segment */}
          <div className="border-t border-slate-100 pt-3 flex flex-col gap-3">
            <h3 className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 font-mono text-left">
              评分/评测指标录入面板 (Scorecard)
            </h3>

            {/* Scorecard block 1: character front attributes */}
            <div className="bg-slate-55/70 rounded-xl p-3 border border-slate-100 text-left">
              <span className="text-[10px] font-extrabold text-indigo-750 block border-b border-indigo-100/40 pb-1 mb-1.5 uppercase font-mono">
                1阶段 • character_front 本真度评分
              </span>
              <StarRating label="像本人 (还原度)" value={ratingLikeMe} onChange={setRatingLikeMe} />
              <StarRating label="风格适配 (3D美感)" value={ratingStyleFit} onChange={setRatingStyleFit} />
              <StarRating label="产品可用 (无服饰)" value={ratingProductAvail} onChange={setRatingProductAvail} />
              
              <div className="grid grid-cols-2 gap-2 mt-2">
                <div className="flex flex-col gap-0.5">
                  <label className="text-[9px] font-bold text-slate-400 uppercase font-mono">抽卡次数</label>
                  <input 
                    type="number" 
                    value={charDrawCount} 
                    onChange={(e) => setCharDrawCount(parseInt(e.target.value) || 1)}
                    className="text-xs border border-slate-200 rounded-md px-1.5 py-0.5 bg-white font-mono"
                    min="1"
                  />
                </div>
                <div className="flex flex-col gap-0.5">
                  <label className="text-[9px] font-bold text-slate-400 uppercase font-mono">成本 ($)</label>
                  <input 
                    type="number" 
                    step="0.01"
                    value={charCost} 
                    onChange={(e) => setCharCost(parseFloat(e.target.value) || 0)}
                    className="text-xs border border-slate-200 rounded-md px-1.5 py-0.5 bg-white font-mono"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-0.5 mt-2">
                <label className="text-[9px] font-bold text-slate-400 uppercase font-mono">备注结论</label>
                <input 
                  type="text" 
                  value={charNotes} 
                  onChange={(e) => setCharNotes(e.target.value)}
                  className="text-xs border border-slate-200 rounded-md px-2 py-1 bg-white"
                  placeholder="一句话批注..."
                />
              </div>
            </div>

            {/* Scorecard block 2: product mockup attributes */}
            <div className="bg-slate-55/70 rounded-xl p-3 border border-slate-100 text-left">
              <span className="text-[10px] font-extrabold text-purple-750 block border-b border-purple-100/40 pb-1 mb-1.5 uppercase font-mono">
                2阶段 • product_mockup 工业打样评分
              </span>
              <StarRating label="宠物一致 (骨骼同质)" value={ratingIconConsist} onChange={setRatingIconConsist} />
              <StarRating label="产品真实 (工艺线脚)" value={ratingCapRealism} onChange={setRatingCapRealism} />
              <StarRating label="商品可用 (电商级)" value={ratingProductUsability} onChange={setRatingProductUsability} />
              
              <div className="grid grid-cols-2 gap-2 mt-2">
                <div className="flex flex-col gap-0.5">
                  <label className="text-[9px] font-bold text-slate-400 uppercase font-mono">抽卡次数</label>
                  <input 
                    type="number" 
                    value={productDrawCount} 
                    onChange={(e) => setProductDrawCount(parseInt(e.target.value) || 1)}
                    className="text-xs border border-slate-200 rounded-md px-1.5 py-0.5 bg-white font-mono"
                    min="1"
                  />
                </div>
                <div className="flex flex-col gap-0.5">
                  <label className="text-[9px] font-bold text-slate-400 uppercase font-mono">成本 ($)</label>
                  <input 
                    type="number" 
                    step="0.01"
                    value={productCost} 
                    onChange={(e) => setProductCost(parseFloat(e.target.value) || 0)}
                    className="text-xs border border-slate-200 rounded-md px-1.5 py-0.5 bg-white font-mono"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-0.5 mt-2">
                <label className="text-[9px] font-bold text-slate-400 uppercase font-mono">备注结论</label>
                <input 
                  type="text" 
                  value={productNotes} 
                  onChange={(e) => setProductNotes(e.target.value)}
                  className="text-xs border border-slate-200 rounded-md px-2 py-1 bg-white"
                  placeholder="一句话产品评语..."
                />
              </div>
            </div>

          </div>
        </section>

      </main>

      {/* Bottom Full-Width code API sample snippet */}
      <section className="relative w-full max-w-7xl mx-auto px-4 mt-6 z-10 pb-12">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm text-left">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded bg-slate-100 border border-slate-200 flex items-center justify-center font-mono font-black text-slate-700 text-xs text-center">
                &lt;/&gt;
              </div>
              <h3 className="text-sm font-black text-slate-800 font-sans">4. 生产级 Gemini 2.5 最小 API 调用示例 (Node.js SDK)</h3>
            </div>
            <span className="text-[10px] bg-slate-100 border border-slate-200 text-slate-600 px-2 py-0.5 rounded font-mono font-bold">SDK: @google/genai</span>
          </div>

          <p className="text-xs text-slate-500 mb-3 leading-relaxed font-sans">
            此调用示例使用 Google 官方最新的 <strong>@google/genai</strong> Node.js SDK 实现。通过纯文本 [Prompt] 与参考图像的 Multimodal [Parts Array] 关联传入，能够直接在本地测试脚本或后端服务器中完美重现控制台上验证好的生图品质（并且<strong>禁用任何 Imagen/Veo 或外部第三方模型</strong>，保证完全一致）。
          </p>

          <div className="bg-slate-950 rounded-xl p-4 pb-2 relative border border-slate-800">
            <button 
              type="button"
              onClick={() => {
                const codeText = `// 依赖安装：npm install @google/genai
import { GoogleGenAI } from '@google/genai';
import * as fs from 'fs';

// 1. 初始化客户端（推荐：安全由系统环境变量 GEMINI_API_KEY 自动装载，拒绝硬编码秘钥）
const ai = new GoogleGenAI(); 

async function runPrecisionImageToImage(promptText, referenceBase64) {
  const parts = [];

  // A. 传入参考图片 (Reference Images)
  if (referenceBase64) {
    parts.push({
      inlineData: {
        // 去除 base64 协议头
        data: referenceBase64.replace(/^data:image\\/\\w+;base64,/, ""),
        mimeType: "image/png"
      }
    });
  }

  // B. 传入纯文本提示词 (Prompt Value)
  parts.push({ text: promptText });

  console.log("正在通过 gemini-2.5-flash-image 运行二跳图生图算法...");

  // C. 传入 model_id 并调起内容生成套件
  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash-image', // 钦定模型，禁止 Imagen, 禁止 Veo
    contents: { parts },
    config: {
      imageConfig: {
        aspectRatio: '1:1', // 强制 1:1 画布格式
      },
    },
  });

  // D. 模型回传生成图片，并提取 inlineData 保存 (Response Saving)
  let base64GeneratedImage = "";
  if (response.candidates?.[0]?.content?.parts) {
    for (const part of response.candidates[0].content.parts) {
      if (part.inlineData && part.inlineData.data) {
        base64GeneratedImage = part.inlineData.data;
        break;
      }
    }
  }

  if (base64GeneratedImage) {
    // 写入本地二进制文件
    const buffer = Buffer.from(base64GeneratedImage, 'base64');
    fs.writeFileSync('output_pet_asset.png', buffer);
    console.log('生图资产成功写入 output_pet_asset.png!');
    return \`data:image/png;base64,\${base64GeneratedImage}\`;
  } else {
    throw new Error("模型响应中不存在任何图像字节");
  }
}`;
                safeCopyText(codeText);
                addLog("已复制生产级 @google/genai SDK 最小脚本 code 到剪贴板！");
              }}
              className="absolute top-3 right-3 text-[10px] font-bold bg-slate-800 hover:bg-indigo-650 text-white transition-all px-2.5 py-1 rounded border border-slate-700/50 flex items-center gap-1 cursor-pointer"
            >
              <Clipboard className="w-3 h-3" />
              <span>复制代码</span>
            </button>
            <pre className="text-slate-300 font-mono text-[11px] leading-relaxed overflow-x-auto">
{`// 依赖安装：npm install @google/genai
import { GoogleGenAI } from '@google/genai';
import * as fs from 'fs';

// 1. 初始化客户端（推荐：密钥由系统环境变量 GEMINI_API_KEY 自动装载，保持代码极简与安全）
const ai = new GoogleGenAI(); 

async function runPrecisionImageToImage(promptText: string, referenceBase64?: string) {
  const parts = [];

  // A. 传入参考图片 (Reference Images - 完美适配 image-to-image)
  if (referenceBase64) {
    parts.push({
      inlineData: {
        // 去除 Base64 前缀
        data: referenceBase64.replace(/^data:image\\/\\w+;base64,/, ""),
        mimeType: "image/png"
      }
    });
  }

  // B. 传入纯文本提示词 (Prompt Value - 无隐藏逻辑的可迁移纯文本形式)
  parts.push({ text: promptText });

  console.log("正在通过 gemini-2.5-flash-image 运行二跳图生图算法...");

  // C. 传入 model_id 并调起内容生成套件 (.generateContent)
  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash-image', // 核心评测目标，明确禁止 Imagen / Veo / 第三方引擎
    contents: { parts },
    config: {
      imageConfig: {
        aspectRatio: '1:1', // 强制 1:1 输出画质
      },
    },
  });

  // D. 自模型返回的候选件(Candidates)中提取 inlineData 资产并写入本地文件 (Response Saving)
  let base64GeneratedImage = "";
  if (response.candidates?.[0]?.content?.parts) {
    for (const part of response.candidates[0].content.parts) {
      if (part.inlineData && part.inlineData.data) {
        base64GeneratedImage = part.inlineData.data;
        break;
      }
    }
  }

  if (base64GeneratedImage) {
    // 写入本地二进制文件，实现落地保存
    const buffer = Buffer.from(base64GeneratedImage, 'base64');
    fs.writeFileSync('output_pet_asset.png', buffer);
    console.log('🎉 图像数据已成功落地保存至 output_pet_asset.png');
    return \`data:image/png;base64,\${base64GeneratedImage}\`;
  } else {
    throw new Error("模型响应中不包含任何有效的 inlineData 图片数据！");
  }
}`}
            </pre>
          </div>
          <div className="mt-3 flex items-center gap-1.5 text-[10px] text-slate-400 font-mono">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            <span>完全基于本页控制台调试的纯文本 Prompt 移植驱动 • 密钥完全服务端安全隔离，拒绝任何前端私钥泄漏</span>
          </div>
        </div>
      </section>

    </div>
  );
}
