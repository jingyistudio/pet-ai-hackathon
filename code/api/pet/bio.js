// api/pet/bio.js — AI 写「灵魂小传」（P0-4 · 路由 /api/pet/bio）。
//   POST { petId } → 取该宠物资料(名/物种/品种/毛色/人格/标签/招牌动作/宣言) → 火山豆包出【一句】有画面感的灵魂小传 → { ok, bio }。
//   仅宠物主人可调(requireOwnPet，防滥用豆包刷成本)。【只生成、不落库】：返回的草稿填进「编辑名片」的小传框，
//   用户看过/可改后点保存才走 updatePet 持久化 → 用户始终掌控公开展示的内容。
//   零新增存储：复用现成豆包(ARK_API_KEY/ARK_MODEL_TEXT)，与 logs-summary 同一套文本能力。
//   🔒 去数值化：提示词明令不许任何分数/天数/打卡/等级；不编造主人没给的隐私(真名/电话/住址)。
//   🛡 内容安全：小传是公开名片字段 → AI 出的草稿在回给前端之前先过 checkText，不过检就不给这一句。
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { arkChat, hasTextModel } from '../../lib/ark-text.js'; // 豆包文本唯一出口（2026-09-22 · 旧 1.5-pro 下线中、第一发就 429）
import { checkText } from '../../lib/wechat-sec.js';


async function requireOwnPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet || pet.ownerId !== userId) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return pet;
}

// 调豆包出一句灵魂小传；任何失败返回 null（调用方回「稍后再试」，绝不伪造）。
async function genBio(pet) {
  if (!hasTextModel()) return null;
  const facts = [
    pet.name ? `名字：${pet.name}` : '',
    pet.species ? `物种：${pet.species}` : '',
    pet.breed ? `品种：${pet.breed}` : '',
    pet.color ? `毛色：${pet.color}` : '',
    pet.personaType || pet.personaName ? `性格：${[pet.personaType, pet.personaName].filter(Boolean).join(' ')}` : '',
    Array.isArray(pet.tags) && pet.tags.length ? `标签：${pet.tags.join('、')}` : '',
    pet.signatureMove ? `招牌动作：${pet.signatureMove}` : '',
    pet.declaration ? `主人替 TA 说：${pet.declaration}` : '',
  ].filter(Boolean).join('\n');
  const system = '你是擅长用一句话勾勒宠物灵魂的文案高手。根据宠物资料，写【一句】15~32 字、有具体画面感、温柔又带一点反差萌的「灵魂小传」，'
    + '像在介绍一个有故事的朋友（参考语感：「怕打雷却敢偷袜子，头上的小鸭伙伴从不离开」）。'
    + '只输出这一句话本身，不要引号、不要解释、不要换行。🔒 不要任何分数/天数/打卡/等级等数字游戏表达；不要编造资料里没有的隐私（真名/电话/住址）。';
  const user = `宠物资料：\n${facts || '（资料不多，发挥想象但别太离谱）'}\n\n请写一句灵魂小传。`;
  // 总预算 9 秒：手机 callContainer 一次最多等 15 秒，后面还有内容安全。
  const out = await arkChat({ tag: 'bio', temperature: 0.85, maxTokens: 120, deadlineMs: 9000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
  let txt = String((out && out.text) || '').trim();
  txt = txt.replace(/^["「『]+/, '').replace(/["」』]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 60); // 去引号/换行/限长
  return txt || null;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const body = await readJson(req);
    const petId = String(body.petId || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);
    const pet = await requireOwnPet(petId, auth.userId);
    const bio = await genBio(pet);
    if (!bio) return json(res, 200, { ok: false, reason: 'ai_unavailable', error: 'AI 开小差，过会儿再试～' }, req);
    // 内容安全：小传是**公开名片字段**（任何打开名片的人都看得到），必须在回给前端之前过一遍 checkText。
    //   之前这里完全没检：私聊里的 assistant 反而检了，公开位反而没检，覆盖优先级是反的。
    //   保存那一步(api/pets/[petId].js patchTexts 含 body.bio)确实还有一道，但那道拦不住「用户看到一句
    //   违规文案」本身，也拦不住前端改成直接展示草稿；出处这里就该先过滤干净。
    //   ⚠️ req 一定要传：不传就拿不到 x-wx-cloudbase-access-token，只剩令牌文件一条路（静默 skip 的老坑）。
    // 降级：判违规 / 审核服务自身报错 → 都不回这句草稿，请主人再点一次换一句；三条路都不通时 checkText
    //   返回 pass:true（skipped），此处放行，不把功能整个弄哑，故障交 lastSecCheck() 探针在后台报警。
    //   scene=1（资料）与保存时 api/pets/[petId].js 对 bio 的口径一致。
    const sec = await checkText(bio, { openid: auth.openid, scene: 1, req });
    if (!sec.pass) {
      return json(res, 200, {
        ok: false,
        reason: sec.failClosed ? 'sec_unavailable' : 'content_blocked',
        secReason: sec.reason || '',
        errcode: sec.errcode,
        error: '这一句还差点意思，再点一次换一句～',
      }, req);
    }
    return json(res, 200, { ok: true, bio }, req);
  } catch (e) {
    return error(res, e);
  }
}
