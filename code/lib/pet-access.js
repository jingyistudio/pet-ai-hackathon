// 「这个人对这只宠物能做什么」——统一判断（家人一起养 第二期 2c · 2026-09-30）
//
// 两种身份：owner（pets.owner_id）、family（pet_members 里 status='active' 的那几位，最多 5 个）。
//   帮忙照看的朋友不在这里：他们拿的是照护卡凭证（boarding token），不登录，走 api/pet/boarding*.js / care-note.js 自己那一路。
//
// ── 09-30 逐个过了一遍「只有主人」的接口，结论（改之前先看这张表）────────────────────────
//   家人也能用：
//     api/pet/health.js        记 / 改 / 删健康记录（体重、疫苗驱虫「已经做了」、喂药、不舒服、便便…），每条记下是谁记的
//     api/pet/care-note.js     GET 看朋友记的「照看记录」（主人隐藏掉的那几条不给家人看；隐藏 / 恢复仍只有主人）
//     api/pet/breed-care.js    这个品种怎么养（通用知识，不含主人的任何东西）
//     api/media/sign.js        只换得到【健康记录里引用着的】私密照片（便便照片）——私密日记的照片同在 pets/<id>/private/ 下，
//                              按路径分不出来，所以按「是不是这只的健康记录里写着的 key」放行，不按前缀放行
//     api/media/upload.js      只能传私密照片（diary_photo 那一类，给便便记录用）；换形象、公开图、视频一律只有主人
//     api/pet/family.js        GET ?petId= 家人拿到的是 familyPetView 那一份（见下）
//   只有主人（这次核过，不放宽）：
//     api/pet/assistant.js     🔴 会读主人最近的私密日记、会写「TA 记得的事」——家人版小助手照 boarding-assistant.js 另起（2f）
//     api/pet/voice-chat.js / voice.js / memories.js   声音设定和「TA 记得的事」是主人和 TA 之间的
//     api/logs.js / logs-summary.js                    私密日记和拿它写的近况
//     api/posts/index.js       以这只的名义发动态
//     api/pet/bio.js           公开小传
//     api/genai/image.js / video.js                    出图 / 做会动版（花的是主人的额度）
//     api/pet/boarding.js（主人那一路）/ boarding-token.js   发照护卡、收回照护卡
//     api/pet/transfer.js      交给新主人
//     api/tag/index.js / api/nfc/scheme.js             身份牌、NFC
//     api/pets/[petId].js      改名、换形象、改资料、删宠物（家人的健康记录走 api/pet/health.js，不走这里）
//     api/pet/reminders.js     成长提醒站内列表：已读标记是按宠物记的，家人点了主人那边的未读就没了——家人收提醒是 2e 的事
//   家人看不到的：开销（expenses）、遛弯 / 日常计数（walks / daily）、走丢设置和主人联系方式（lost、ownerPhone、照护卡里主人的电话微信）、
//     拿私密日记写的近况（boarding.recap、ai_recap）、订单、身份牌设置、预留位（externalRefs / consents）。
import { getPetById } from './pets.js';
import { activeMembership } from './pet-members.js';

export const OWNER = 'owner';
export const FAMILY = 'family';

function fail(message, status) { const e = new Error(message); e.status = status; return e; }

export async function petRole(pet, userId) {
  if (!pet || !userId) return null;
  if (pet.ownerId && pet.ownerId === userId) return OWNER;
  return (await activeMembership(pet.id, userId)) ? FAMILY : null;
}

// 拿到这只宠物 + 这个人的身份；allow 里没有这个身份就 403（和改之前各接口的说法一致：没这只 404、不是你的 403）。
export async function requirePetAccess(petId, userId, { allow = [OWNER] } = {}) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet) throw fail('Pet not found', 404);
  const role = await petRole(pet, userId);
  if (!role || !allow.includes(role)) throw fail('Forbidden', 403);
  return { pet, role };
}

const PROFILE_FOR_FAMILY = ['sex', 'birthday', 'weight', 'sterilized', 'vaccine', 'allergies', 'medication',
  'food', 'toilet', 'fears', 'comfort', 'vet', 'chipId', 'health', 'skills', 'along', 'ageAsOf'];

// 家人手机上拿到的那一份：会动的主页 + 基础资料 + 完整健康档案 + 照护卡里「怎么照顾」的内容。
//   白名单写法：以后 profile / pets 表多了新字段，默认【不】给家人，要给就在这里加一行。
export function familyPetView(pet) {
  if (!pet) return null;
  const p = pet.profile || {};
  const profile = {};
  PROFILE_FOR_FAMILY.forEach((k) => { if (p[k] !== undefined) profile[k] = p[k]; });
  if (p.boarding && typeof p.boarding === 'object') {
    const b = p.boarding;
    const o = (b.owner && typeof b.owner === 'object') ? b.owner : {};
    profile.boarding = {
      basicsLine: b.basicsLine || '', careLine: b.careLine || '', feeding: b.feeding || '', forbidden: b.forbidden || '',
      toilet: b.toilet || '', cautions: b.cautions || '', habit: b.habit || '', feedWhat: b.feedWhat || '', note: b.note || '',
      // 主人的电话 / 微信 / 备用联系人不给（§3「看不到：主人的手机号和微信」）；医院和「能不能先带去看」是照顾 TA 要用的，给。
      owner: { emergencyVet: o.emergencyVet || '', canTreat: !!o.canTreat },
    };
  }
  return {
    id: pet.id, name: pet.name, species: pet.species, breed: pet.breed, color: pet.color, age: pet.age,
    personaType: pet.personaType, personaName: pet.personaName, personaTagline: pet.personaTagline,
    tags: pet.tags || [], signatureMove: pet.signatureMove, bio: pet.bio,
    imageUrl: pet.imageUrl, idleWebp: pet.idleWebp, idleGif: pet.idleGif, poster: pet.poster, skillClips: pet.skillClips,
    scene: pet.scene, homeLayout: pet.homeLayout || [],
    createdAt: pet.createdAt, ageGrows: pet.ageGrows,
    animUnlocked: pet.animUnlocked === true,
    profile,
    // 前端据此藏掉只有主人才有的按钮（改名、换形象、交接、身份牌、照护卡、邀请家人…）
    role: FAMILY,
  };
}

// 这只宠物的健康记录里引用着的私密照片 key（便便照片等）。家人只换得到这里面的。
export function healthPhotoKeys(profile) {
  const out = new Set();
  const h = (profile && profile.health) || {};
  Object.keys(h).forEach((kind) => {
    const list = h[kind];
    if (!Array.isArray(list)) return;
    list.forEach((it) => {
      if (it && Array.isArray(it.photos)) it.photos.forEach((k) => { if (typeof k === 'string' && k) out.add(k); });
    });
  });
  return out;
}
